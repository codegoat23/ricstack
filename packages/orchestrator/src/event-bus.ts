import { EventEmitter } from 'node:events';
import type { JobEvent, JobRecord } from '@ricstack/core';

export interface OrchestratorEvents {
  event: [event: JobEvent];
  jobUpdated: [job: JobRecord];
}

export class OrchestratorEventBus {
  private readonly emitter = new EventEmitter();

  emitEvent(event: JobEvent): void {
    this.emitter.emit('event', event);
  }

  emitJobUpdated(job: JobRecord): void {
    this.emitter.emit('jobUpdated', job);
  }

  onEvent(listener: (event: JobEvent) => void): () => void {
    this.emitter.on('event', listener);
    return () => this.emitter.off('event', listener);
  }

  onJobUpdated(listener: (job: JobRecord) => void): () => void {
    this.emitter.on('jobUpdated', listener);
    return () => this.emitter.off('jobUpdated', listener);
  }
}
