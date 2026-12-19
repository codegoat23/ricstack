export interface JobPortAllocation {
  builder: number;
  reviewerUx: number;
  reviewerUi: number;
  extra: number;
}

export class PortAllocator {
  private readonly base: number;
  private readonly step: number;

  constructor(base = 5100, step = 10) {
    this.base = base;
    this.step = step;
  }

  allocate(jobSequence: number): JobPortAllocation {
    const offset = this.base + jobSequence * this.step;
    return {
      builder: offset,
      reviewerUx: offset + 1,
      reviewerUi: offset + 2,
      extra: offset + 3,
    };
  }
}
