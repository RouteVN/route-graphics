/**
 * Particle Emitter - Core emitter implementation.
 * Adapted from @pixi/particle-emitter (MIT License)
 * Original Copyright (c) 2015 CloudKid
 */

import { Particle } from "./particle.js";
import { getBehavior } from "../util/registries.js";
import { SeededRandom } from "./seededRandom.js";
import { sampleRange } from "../util/sampling.js";

function isTextureSelector(texture) {
  return (
    typeof texture === "object" &&
    texture !== null &&
    !Array.isArray(texture) &&
    typeof texture.mode === "string" &&
    Array.isArray(texture.items)
  );
}

// Steps used to move a particle along its path before it is first drawn.
const ADVANCE_STEPS = 20;

/**
 * Whether a particle past one side of the bounds stays past it for the rest of
 * its life. Positive velocity and acceleration point away from the bounds.
 */
function staysOutside(distance, velocity, acceleration, timeLeft) {
  // A particle that moves in but is pushed out is closest when it turns back.
  const time =
    velocity < 0 && acceleration > 0
      ? Math.min(timeLeft, -velocity / acceleration)
      : timeLeft;

  return distance + (velocity + (acceleration * time) / 2) * time > 0;
}

/**
 * Particle Emitter
 *
 * Manages particle lifecycle, spawning, recycling, and behavior execution.
 */
export class Emitter {
  /**
   * Container holding all particles
   * @type {Container}
   */
  container = null;

  /**
   * Particle texture
   * @type {Texture}
   */
  texture = null;

  /**
   * Optional texture selector for per-particle or per-wave assignment.
   * @type {{mode: string, pick?: string, items: Array<{texture: Texture, weight?: number}>}|null}
   */
  textureSelector = null;

  /**
   * Cycle cursor for texture selector mode `cycle`.
   * @type {number}
   */
  _textureCycleIndex = 0;

  /**
   * First active particle (linked list head)
   * @type {Particle|null}
   */
  _activeFirst = null;

  /**
   * Last active particle (linked list tail)
   * @type {Particle|null}
   */
  _activeLast = null;

  /**
   * First pooled particle (for recycling)
   * @type {Particle|null}
   */
  _poolFirst = null;

  /**
   * Number of active particles
   * @type {number}
   */
  particleCount = 0;

  /**
   * Maximum particles allowed
   * @type {number}
   */
  maxParticles = 1000;

  /**
   * Particle lifetime range
   * @type {{min: number, max: number}}
   */
  lifetime = { min: 1, max: 2 };

  /**
   * Spawn frequency in seconds (0 = spawn all at once)
   * @type {number}
   */
  frequency = 0.1;

  /**
   * Particles to emit per spawn
   * @type {number}
   */
  particlesPerWave = 1;

  /**
   * Time since last spawn
   * @type {number}
   */
  _spawnTimer = 0;

  /**
   * Emitter lifetime (-1 = infinite)
   * @type {number}
   */
  emitterLifetime = -1;

  /**
   * Current emitter age
   * @type {number}
   */
  _emitterAge = 0;

  /**
   * Whether emitter is actively emitting
   * @type {boolean}
   */
  emit = true;

  /**
   * Whether emitter is destroyed
   * @type {boolean}
   */
  destroyed = false;

  /**
   * Init behaviors (run once per particle on spawn)
   * @type {Array}
   */
  initBehaviors = [];

  /**
   * Update behaviors (run every frame)
   * @type {Array}
   */
  updateBehaviors = [];

  /**
   * Recycle behaviors (run when particle dies)
   * @type {Array}
   */
  recycleBehaviors = [];

  /**
   * Spawn area bounds (for recycling particles that go off-screen)
   * @type {{x: number, y: number, width: number, height: number}|null}
   */
  spawnBounds = null;

  /**
   * Whether to recycle particles that leave spawn bounds
   * @type {boolean}
   */
  recycleOnBounds = false;

  /**
   * Constant acceleration of the motion behaviors (pixels/sec²)
   * @type {{x: number, y: number}}
   */
  _acceleration = { x: 0, y: 0 };

  /**
   * Speed limit of the motion behaviors (0 = no limit)
   * @type {number}
   */
  _maxSpeed = 0;

  /**
   * Seeded random number generator (null = use Math.random)
   * @type {SeededRandom|null}
   */
  rng = null;

  /**
   * Create a new Emitter
   * @param {Container} container - Container to add particles to
   * @param {Object} config - Emitter configuration
   */
  constructor(container, config) {
    this.container = container;
    this.init(config);
  }

  /**
   * Initialize emitter with config
   * @param {Object} config
   */
  init(config) {
    // Initialize seeded RNG if seed is provided
    this.rng =
      config.seed !== undefined && config.seed !== null
        ? new SeededRandom(config.seed)
        : null;

    // Set texture
    if (config.texture) {
      if (isTextureSelector(config.texture)) {
        this.textureSelector = config.texture;
        this.texture = config.texture.items[0]?.texture ?? null;
      } else {
        this.textureSelector = null;
        this.texture = config.texture;
      }
    }
    this._textureCycleIndex = 0;

    // Lifetime
    if (config.lifetime) {
      this.lifetime.min = config.lifetime.min ?? 1;
      this.lifetime.max = config.lifetime.max ?? config.lifetime.min ?? 2;
      this.lifetime.distribution = config.lifetime.distribution;
    }

    // Spawn settings
    this.frequency = config.frequency ?? 0.1;
    this.particlesPerWave = config.particlesPerWave ?? 1;
    this.maxParticles = config.maxParticles ?? 1000;
    this.emitterLifetime = config.emitterLifetime ?? -1;

    // Bounds
    this.spawnBounds = null;
    this.recycleOnBounds = false;
    if (config.spawnBounds) {
      this.spawnBounds = config.spawnBounds;
      this.recycleOnBounds = config.recycleOnBounds ?? false;
    }

    // Parse behaviors
    this.initBehaviors = [];
    this.updateBehaviors = [];
    this.recycleBehaviors = [];
    this._acceleration = { x: 0, y: 0 };
    this._maxSpeed = 0;

    if (config.behaviors) {
      for (const behaviorConfig of config.behaviors) {
        const BehaviorClass = getBehavior(behaviorConfig.type);
        if (!BehaviorClass) {
          console.warn(`Unknown behavior type: ${behaviorConfig.type}`);
          continue;
        }

        const behavior = new BehaviorClass(behaviorConfig.config);

        // All behaviors can init
        if (behavior.initParticles) {
          this.initBehaviors.push(behavior);
        }

        // Check if behavior has update method
        if (behavior.updateParticle) {
          this.updateBehaviors.push(behavior);
        }

        // Check if behavior has recycle method
        if (behavior.recycleParticle) {
          this.recycleBehaviors.push(behavior);
        }

        this._acceleration.x += behavior.accelX ?? 0;
        this._acceleration.y += behavior.accelY ?? 0;
        this._maxSpeed = behavior.maxSpeed ?? this._maxSpeed;
      }
    }

    // Reset state
    this._spawnTimer = 0;
    this._emitterAge = 0;
    this.emit = config.emit ?? true;
  }

  /**
   * Create a new particle or get one from the pool
   * @returns {Particle}
   */
  _createParticle() {
    let particle;

    if (this._poolFirst) {
      // Reuse from pool
      particle = this._poolFirst;
      this._poolFirst = particle.next;
      particle.next = null;
    } else {
      // Create new
      particle = new Particle(this);
    }

    return particle;
  }

  /**
   * Remove a particle from the active linked list without recycling it.
   * This is used when a particle was destroyed externally by a parent
   * container teardown.
   * @param {Particle} particle
   */
  _unlinkActiveParticle(particle) {
    if (!particle) return false;

    const isActive =
      particle === this._activeFirst ||
      particle === this._activeLast ||
      particle.prev !== null ||
      particle.next !== null;

    if (!isActive) {
      return false;
    }

    if (particle.prev) {
      particle.prev.next = particle.next;
    } else {
      this._activeFirst = particle.next;
    }

    if (particle.next) {
      particle.next.prev = particle.prev;
    } else {
      this._activeLast = particle.prev;
    }

    particle.prev = null;
    particle.next = null;
    if (!this._activeFirst) {
      this._activeLast = null;
      this.particleCount = 0;
    } else {
      this.particleCount = Math.max(0, this.particleCount - 1);
    }
    return true;
  }

  /**
   * Spawn a wave of particles
   * @param {number} count - Number to spawn
   * @returns {Particle|null} - First particle in spawned chain
   */
  spawn(count) {
    if (this.destroyed || count <= 0) return null;

    // Respect max particles
    const available = this.maxParticles - this.particleCount;
    count = Math.min(count, available);

    if (count <= 0) return null;

    const waveTexture =
      this.textureSelector?.pick === "perWave" ? this._pickTexture() : null;

    // Create particle chain
    let first = null;
    let last = null;

    for (let i = 0; i < count; i++) {
      const particle = this._createParticle();
      particle.texture = waveTexture ?? this._pickTexture();

      // Calculate lifetime
      const lifetime = sampleRange(this.random.bind(this), this.lifetime);
      particle.init(lifetime);

      // Add to chain
      if (!first) {
        first = particle;
      }
      if (last) {
        last.next = particle;
        particle.prev = last;
      }
      last = particle;

      // Add to display
      this.container.addChild(particle);
    }

    // Run init behaviors on the chain
    for (const behavior of this.initBehaviors) {
      behavior.initParticles(first);
    }

    // Add chain to active list
    if (this._activeLast) {
      this._activeLast.next = first;
      first.prev = this._activeLast;
    } else {
      this._activeFirst = first;
    }
    this._activeLast = last;

    this.particleCount += count;

    return first;
  }

  /**
   * Spawn a single wave immediately
   */
  emitNow() {
    this.spawn(this.particlesPerWave);
  }

  /**
   * Recycle a particle back to the pool
   * @param {Particle} particle
   */
  recycle(particle) {
    if (!particle || particle.destroyed) {
      this._unlinkActiveParticle(particle);
      return;
    }

    // Run recycle behaviors
    for (const behavior of this.recycleBehaviors) {
      behavior.recycleParticle(particle);
    }

    if (!this._unlinkActiveParticle(particle)) {
      return;
    }

    // Remove from display
    if (particle.parent) {
      particle.parent.removeChild(particle);
    }

    // Add to pool
    particle.next = this._poolFirst;
    this._poolFirst = particle;
  }

  /**
   * Whether a particle is outside the spawn bounds
   * @param {Particle} particle
   * @returns {boolean}
   */
  isOutsideBounds(particle) {
    const bounds = this.spawnBounds;
    return (
      bounds !== null &&
      (particle.x < bounds.x ||
        particle.x > bounds.x + bounds.width ||
        particle.y < bounds.y ||
        particle.y > bounds.y + bounds.height)
    );
  }

  /**
   * Whether a particle that has not been inside the spawn bounds yet stays
   * outside until it dies. One from a source outside the bounds is usually on
   * its way in.
   * @param {Particle} particle
   * @returns {boolean}
   */
  _neverEnters(particle) {
    const { x, y, width, height } = this.spawnBounds;
    const { x: accelX, y: accelY } = this._acceleration;
    const timeLeft = particle.maxLife - particle.age;
    let { x: velX, y: velY } = particle.velocity;

    // Motion behaviors limit the starting speed only on their first update.
    const speed = Math.hypot(velX, velY);
    if (this._maxSpeed > 0 && speed > this._maxSpeed) {
      velX *= this._maxSpeed / speed;
      velY *= this._maxSpeed / speed;
    }

    const right = x + width;
    const bottom = y + height;
    return (
      (particle.x < x &&
        staysOutside(x - particle.x, -velX, -accelX, timeLeft)) ||
      (particle.x > right &&
        staysOutside(particle.x - right, velX, accelX, timeLeft)) ||
      (particle.y < y &&
        staysOutside(y - particle.y, -velY, -accelY, timeLeft)) ||
      (particle.y > bottom &&
        staysOutside(particle.y - bottom, velY, accelY, timeLeft))
    );
  }

  /**
   * Age a new particle and move it to where its own motion takes it by then
   * @param {Particle} particle
   * @param {number} seconds
   */
  advance(particle, seconds) {
    const deltaSec = seconds / ADVANCE_STEPS;
    for (let step = 0; step < ADVANCE_STEPS; step++) {
      if (this.recycleOutsideBounds(particle)) return;
      particle.age += deltaSec;
      for (const behavior of this.updateBehaviors) {
        behavior.updateParticle(particle, deltaSec);
      }
    }
    this.recycleOutsideBounds(particle);
  }

  /**
   * Recycle a particle that has left the spawn bounds, or never gets there
   * @param {Particle} particle
   * @returns {boolean} Whether it was recycled
   */
  recycleOutsideBounds(particle) {
    if (!this.isOutsideBounds(particle)) {
      particle.hasEnteredBounds = true;
      return false;
    }
    if (!particle.hasEnteredBounds && !this._neverEnters(particle)) {
      return false;
    }

    this.recycle(particle);
    return true;
  }

  /**
   * Update emitter and all particles
   * @param {number} deltaSec - Time delta in seconds
   */
  update(deltaSec) {
    if (this.destroyed) return;

    // Update emitter lifetime
    if (this.emitterLifetime > 0) {
      this._emitterAge += deltaSec;
      if (this._emitterAge >= this.emitterLifetime) {
        this.emit = false;
      }
    }

    // Spawn new particles
    if (this.emit) {
      if (this.frequency <= 0) {
        // Burst mode: spawn all particles at once immediately
        this.spawn(this.particlesPerWave);
        this.emit = false; // Only spawn once for burst
      } else {
        this._spawnTimer += deltaSec;
        while (this._spawnTimer >= this.frequency) {
          this._spawnTimer -= this.frequency;
          this.spawn(this.particlesPerWave);
        }
      }
    }

    // Update active particles
    let particle = this._activeFirst;
    while (particle) {
      const next = particle.next; // Store next before potential recycle

      if (particle.destroyed || !particle.position) {
        this._unlinkActiveParticle(particle);
        particle = next;
        continue;
      }

      // Age particle
      particle.age += deltaSec;

      // Check if particle should die
      if (particle.age >= particle.maxLife) {
        this.recycle(particle);
        particle = next;
        continue;
      }

      // Check bounds if enabled
      if (this.recycleOnBounds && this.recycleOutsideBounds(particle)) {
        particle = next;
        continue;
      }

      // Run update behaviors
      for (const behavior of this.updateBehaviors) {
        behavior.updateParticle(particle, deltaSec);
      }

      particle = next;
    }
  }

  /**
   * Stop emitting and optionally kill all particles
   * @param {boolean} [killParticles=false]
   */
  stop(killParticles = false) {
    this.emit = false;

    if (killParticles) {
      while (this._activeFirst) {
        this.recycle(this._activeFirst);
      }
    }
  }

  /**
   * Restart emitter
   */
  restart() {
    this._emitterAge = 0;
    this._spawnTimer = 0;
    this.emit = true;
  }

  /**
   * Get a random number between 0 and 1.
   * Uses seeded RNG if available, otherwise Math.random().
   * @returns {number} Random value in [0, 1)
   */
  random() {
    return this.rng ? this.rng.next() : Math.random();
  }

  /**
   * Resolve the texture for a newly spawned particle.
   * @returns {Texture|null}
   */
  _pickTexture() {
    if (!this.textureSelector) {
      return this.texture;
    }

    const { mode, items } = this.textureSelector;
    if (!items.length) return this.texture;

    if (mode === "cycle") {
      const item = items[this._textureCycleIndex % items.length];
      this._textureCycleIndex += 1;
      return item.texture;
    }

    if (mode === "random") {
      const totalWeight = items.reduce(
        (sum, item) => sum + (item.weight ?? 1),
        0,
      );

      let cursor = this.random() * totalWeight;
      for (const item of items) {
        cursor -= item.weight ?? 1;
        if (cursor <= 0) {
          return item.texture;
        }
      }

      return items[items.length - 1].texture;
    }

    return items[0].texture;
  }

  /**
   * Clean up emitter
   */
  destroy() {
    if (this.destroyed) return;

    this.destroyed = true;
    this.emit = false;

    // Destroy all active particles
    let particle = this._activeFirst;
    while (particle) {
      const next = particle.next;
      particle.destroy();
      particle = next;
    }

    // Destroy pooled particles
    particle = this._poolFirst;
    while (particle) {
      const next = particle.next;
      particle.destroy();
      particle = next;
    }

    this._activeFirst = null;
    this._activeLast = null;
    this._poolFirst = null;

    this.initBehaviors = [];
    this.updateBehaviors = [];
    this.recycleBehaviors = [];
  }
}
