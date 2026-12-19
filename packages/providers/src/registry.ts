import { parseModelSpec, type ModelProvider, type ProviderRequest, type ProviderResponse } from './types.js';

export class ProviderRegistry {
  private readonly providers = new Map<string, ModelProvider>();

  register(provider: ModelProvider): this {
    this.providers.set(provider.id, provider);
    return this;
  }

  get(providerId: string): ModelProvider {
    const provider = this.providers.get(providerId);
    if (!provider) {
      const available = Array.from(this.providers.keys()).join(', ') || '(none)';
      throw new Error(`Provider "${providerId}" is not registered. Registered providers: ${available}`);
    }
    return provider;
  }

  has(providerId: string): boolean {
    return this.providers.has(providerId);
  }

  list(): string[] {
    return Array.from(this.providers.keys());
  }

  async complete(modelSpec: string, request: Omit<ProviderRequest, 'model'>): Promise<{
    providerId: string;
    modelName: string;
    response: ProviderResponse;
  }> {
    const { providerId, modelName } = parseModelSpec(modelSpec);
    const provider = this.get(providerId);
    const response = await provider.complete({ ...request, model: modelName });
    return { providerId, modelName, response };
  }
}
