import { check, integer } from "../shared.js";
import type { Inventory, ProductsRepository } from "./ports.js";
export class Catalog implements Inventory {
  constructor(private repo: ProductsRepository) {}
  create(
    name: unknown,
    priceKopecks: unknown,
    stock: unknown,
    currency: unknown = "RUB",
  ) {
    check(currency === "RUB" || currency === "USD" || currency === "EUR");
    check(typeof name === "string" && name.trim() && name.length <= 200);
    integer(priceKopecks);
    integer(stock, 0);
    return this.repo.create({
      name: name.trim(),
      priceKopecks,
      stock,
      currency,
    });
  }
  list() {
    return this.repo.list();
  }
  async lookup(id: number, lock = false) {
    const product = await this.repo.get(id, lock);
    check(product, "product_not_found");
    return product;
  }
  async reserve(id: number, quantity: number) {
    const product = await this.lookup(id, true);
    check(product.stock >= quantity, "out_of_stock");
    await this.repo.setStock(id, product.stock - quantity);
    return product;
  }
  async release(id: number, quantity: number) {
    const product = await this.lookup(id, true);
    await this.repo.setStock(id, product.stock + quantity);
  }
}
