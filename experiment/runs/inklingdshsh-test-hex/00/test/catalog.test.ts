import { describe, expect, it } from 'vitest';
import { NotFoundError, ValidationError } from '../src/shared/errors.js';
import { buildHarness, seedProduct } from './helpers/harness.js';

describe('catalog context', () => {
  it('creates, lists and updates products', async () => {
    const h = buildHarness();
    const product = await h.createProduct.execute({ name: 'Mouse', priceKopecks: 199900, stock: 42 });

    expect(product.priceKopecks).toBe(199900);
    expect(product.stock).toBe(42);

    const list = await h.listProducts.execute();
    expect(list).toHaveLength(1);
    expect(list[0]!.name).toBe('Mouse');

    const updated = await h.updateProduct.execute(product.id, { priceKopecks: 250000, stock: 10 });
    expect(updated.priceKopecks).toBe(250000);
    expect(updated.stock).toBe(10);
  });

  it('validates price (kopecks must be an integer) and stock', async () => {
    const h = buildHarness();
    await expect(h.createProduct.execute({ name: 'X', priceKopecks: -1, stock: 0 }))
      .rejects.toThrow(ValidationError);
    await expect(h.createProduct.execute({ name: 'X', priceKopecks: 19.9, stock: 0 }))
      .rejects.toThrow(ValidationError);
    await expect(h.createProduct.execute({ name: 'X', priceKopecks: 100, stock: 1.5 }))
      .rejects.toThrow(ValidationError);
    await expect(h.createProduct.execute({ name: '  ', priceKopecks: 100, stock: 0 }))
      .rejects.toThrow(ValidationError);
  });

  it('rejects updates with nothing to change and unknown products', async () => {
    const h = buildHarness();
    const product = await seedProduct(h);

    await expect(h.updateProduct.execute(product.id, {})).rejects.toThrow(ValidationError);
    await expect(h.updateProduct.execute('no-such-id', { stock: 1 })).rejects.toThrow(NotFoundError);
  });
});
