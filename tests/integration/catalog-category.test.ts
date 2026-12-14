import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  createCategoryFixture,
  createProductFixture,
  db,
  ensureRoles,
  resetDatabase,
  teardown,
} from '../helpers/db';
import {
  createCategory,
  deleteCategory,
  updateCategory,
} from '@/modules/catalog/category-service';
import { getCategoryAncestors, getCategoryTree, listProducts } from '@/modules/catalog/repository';
import { publishProduct } from '@/modules/catalog/product-service';
import { categories } from '@/modules/catalog/schema';
import { productListQuerySchema } from '@/modules/catalog/validation';

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

const q = (over: Record<string, unknown> = {}) => ({
  ...productListQuerySchema.parse({}),
  ...over,
});

describe('materialised paths', () => {
  it('builds path and depth from the parent chain', async () => {
    const men = await createCategoryFixture('Men');
    const clothing = await createCategoryFixture('Clothing', men.id);
    const shirts = await createCategoryFixture('Shirts', clothing.id);

    expect(men.depth).toBe(0);
    expect(clothing.depth).toBe(1);
    expect(shirts.depth).toBe(2);
    expect(shirts.path).toBe(`${clothing.path}/${shirts.slug}`);
  });

  it('rewrites the whole subtree when a parent changes', async () => {
    const men = await createCategoryFixture('Men');
    const women = await createCategoryFixture('Women');
    const clothing = await createCategoryFixture('Clothing', men.id);
    const shirts = await createCategoryFixture('Shirts', clothing.id);

    await updateCategory(clothing.id, { parentId: women.id }, null);

    const [movedChild] = await db().select().from(categories).where(eq(categories.id, shirts.id));
    expect(movedChild.path.startsWith(women.path)).toBe(true);
    expect(movedChild.depth).toBe(2);
  });

  it('rewrites descendant paths when a slug changes', async () => {
    const men = await createCategoryFixture('Men');
    const shirts = await createCategoryFixture('Shirts', men.id);

    await updateCategory(men.id, { slug: 'gentlemen' }, null);

    const [child] = await db().select().from(categories).where(eq(categories.id, shirts.id));
    expect(child.path.startsWith('/gentlemen/')).toBe(true);
  });

  it('refuses a cycle', async () => {
    const men = await createCategoryFixture('Men');
    const clothing = await createCategoryFixture('Clothing', men.id);

    await expect(updateCategory(men.id, { parentId: clothing.id }, null)).rejects.toThrow(
      /beneath one of its own descendants/i
    );
  });

  it('refuses self-parenting', async () => {
    const men = await createCategoryFixture('Men');
    await expect(updateCategory(men.id, { parentId: men.id }, null)).rejects.toThrow(
      /its own parent/i
    );
  });

  it('enforces the depth ceiling', async () => {
    let parent = await createCategoryFixture('L0');
    for (let i = 1; i <= 5; i++) {
      parent = await createCategoryFixture(`L${i}`, parent.id);
    }
    await expect(createCategoryFixture('L6', parent.id)).rejects.toThrow(/levels deep/i);
  });

  it('produces breadcrumbs from the path', async () => {
    const men = await createCategoryFixture('Men');
    const clothing = await createCategoryFixture('Clothing', men.id);
    const shirts = await createCategoryFixture('Shirts', clothing.id);

    const trail = await getCategoryAncestors(shirts.path);
    expect(trail.map((t) => t.name)).toEqual(['Men', 'Clothing']);
  });
});

describe('subtree browsing', () => {
  it('includes descendants when filtering by a parent category', async () => {
    const men = await createCategoryFixture('Men');
    const shirts = await createCategoryFixture('Shirts', men.id);

    const product = await createProductFixture({ categoryIds: [shirts.id] });
    await publishProduct(product.id, product.version, null);

    const result = await listProducts(q({ category: men.slug }));
    expect(result.items.map((i) => i.id)).toContain(product.id);
  });

  it('counts the subtree, matching what the filter returns', async () => {
    const men = await createCategoryFixture('Men');
    const shirts = await createCategoryFixture('Shirts', men.id);

    const product = await createProductFixture({ categoryIds: [shirts.id] });
    await publishProduct(product.id, product.version, null);

    const tree = await getCategoryTree();
    const menNode = tree.find((n) => n.slug === men.slug)!;
    const listed = await listProducts(q({ category: men.slug }));

    expect(menNode.productCount).toBe(listed.items.length);
    expect(menNode.productCount).toBe(1);
  });

  it('excludes drafts from counts', async () => {
    const men = await createCategoryFixture('Men');
    await createProductFixture({ categoryIds: [men.id] }); // left as a draft

    const tree = await getCategoryTree();
    expect(tree.find((n) => n.slug === men.slug)!.productCount).toBe(0);
  });
});

describe('deletion safety', () => {
  it('refuses to delete a category still holding products', async () => {
    const shirts = await createCategoryFixture('Shirts');
    await createProductFixture({ categoryIds: [shirts.id] });

    await expect(deleteCategory(shirts.id, null)).rejects.toThrow(/still contains/i);
  });

  it('refuses to delete a category with subcategories', async () => {
    const men = await createCategoryFixture('Men');
    await createCategoryFixture('Shirts', men.id);

    await expect(deleteCategory(men.id, null)).rejects.toThrow(/subcategor/i);
  });

  it('deletes an empty leaf', async () => {
    const spare = await createCategoryFixture('Spare');
    await expect(deleteCategory(spare.id, null)).resolves.toBeUndefined();

    const tree = await getCategoryTree();
    expect(tree.find((n) => n.slug === spare.slug)).toBeUndefined();
  });
});

describe('slug allocation', () => {
  it('discriminates a colliding category slug', async () => {
    const base = {
      name: 'Shirts',
      slug: 'shirts',
      parentId: null,
      description: null,
      imageUrl: null,
      position: 0,
      isActive: true,
      seoTitle: null,
      seoDescription: null,
    };
    const first = await createCategory(base, null);
    const second = await createCategory(base, null);

    expect(first.slug).toBe('shirts');
    expect(second.slug).toBe('shirts-2');
  });
});
