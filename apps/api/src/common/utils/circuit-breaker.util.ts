import { ServiceUnavailableException, Logger } from '@nestjs/common';

export enum CircuitState {
  CLOSED = 'CLOSED', // Normal operation — all requests pass through
  OPEN = 'OPEN', // Failing — requests are rejected immediately
  HALF_OPEN = 'HALF_OPEN', // Probing — one request allowed to test recovery
}

interface CircuitBreakerConfig {
  failureThreshold: number; // consecutive failures before tripping open
  successThreshold: number; // consecutive successes to close from half-open
  openDurationMs: number; // ms to stay open before attempting half-open
}

export class CircuitBreaker {
  private state = CircuitState.CLOSED;
  private failures = 0;
  private successes = 0;
  private openedAt = 0;
  private readonly logger = new Logger('CircuitBreaker');

  constructor(
    private readonly name: string,
    private readonly config: CircuitBreakerConfig = {
      failureThreshold: 5,
      successThreshold: 2,
      openDurationMs: 60_000,
    },
  ) {}

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (this.state === CircuitState.OPEN) {
      if (Date.now() - this.openedAt >= this.config.openDurationMs) {
        this.transition(CircuitState.HALF_OPEN);
      } else {
        throw new ServiceUnavailableException(
          `[${this.name}] Service is temporarily unavailable. Please try again shortly.`,
        );
      }
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (err) {
      this.onFailure(err as Error);
      throw err;
    }
  }

  private onSuccess(): void {
    this.failures = 0;
    if (this.state === CircuitState.HALF_OPEN) {
      this.successes++;
      if (this.successes >= this.config.successThreshold) {
        this.transition(CircuitState.CLOSED);
      }
    }
  }

  private onFailure(err: Error): void {
    this.successes = 0;
    this.failures++;

    this.logger.warn(
      `[${this.name}] Failure ${this.failures}/${this.config.failureThreshold}: ${err.message}`,
    );

    if (this.state === CircuitState.CLOSED && this.failures >= this.config.failureThreshold) {
      this.openedAt = Date.now();
      this.transition(CircuitState.OPEN);
    } else if (this.state === CircuitState.HALF_OPEN) {
      this.openedAt = Date.now();
      this.transition(CircuitState.OPEN);
    }
  }

  private transition(newState: CircuitState): void {
    this.logger.warn(`[${this.name}] Circuit state: ${this.state} → ${newState}`);
    this.state = newState;
    if (newState === CircuitState.CLOSED) {
      this.failures = 0;
      this.successes = 0;
    }
  }

  getState(): CircuitState {
    return this.state;
  }

  getFailureCount(): number {
    return this.failures;
  }
}
