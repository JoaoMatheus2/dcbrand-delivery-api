/**
 * Migra as imagens dos produtos (Vercel Blob -> Cloudinary).
 *
 * Uso (dentro de admin-api, com .env preenchido):
 *   node scripts/migrate-images-to-cloudinary.js --dry-run   # só mostra o que faria
 *   node scripts/migrate-images-to-cloudinary.js             # migra de verdade
 *
 * - Só mexe em URLs que NÃO são do Cloudinary.
 * - Atualiza só o campo `url` (não dispara os cálculos de preço do model).
 * - Imagem que falhar no download fica como está e entra no relatório final.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const Product = require('../src/models/Product');
const { uploadImage } = require('../src/services/cloudinary');

const DRY = process.argv.includes('--dry-run');
const isCloudinary = (u) => /res\.cloudinary\.com/.test(u || '');

async function migrateUrl(url, label) {
  const result = await uploadImage(url, label);
  return result.secure_url;
}

(async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  console.log(`Conectado. Modo: ${DRY ? 'DRY-RUN' : 'MIGRAÇÃO REAL'}\n`);

  const products = await Product.find({});
  const cache = new Map(); // mesma URL usada em vários lugares = 1 upload
  const failed = [];
  let ok = 0, skipped = 0;

  for (const product of products) {
    const sets = {};

    const handle = async (img, path, tag) => {
      if (!img?.url || isCloudinary(img.url)) { skipped++; return; }
      if (DRY) { console.log(`[dry] ${product.sku} ${tag}: ${img.url}`); ok++; return; }
      try {
        if (!cache.has(img.url)) cache.set(img.url, await migrateUrl(img.url, `${product.sku}-${tag}`));
        sets[path] = cache.get(img.url);
        ok++;
        console.log(`✅ ${product.sku} ${tag}`);
      } catch (e) {
        failed.push({ sku: product.sku, name: product.name, tag, url: img.url, error: e.message });
        console.log(`❌ ${product.sku} ${tag}: ${e.message}`);
      }
    };

    for (let i = 0; i < (product.images || []).length; i++) {
      await handle(product.images[i], `images.${i}.url`, `img${i}`);
    }
    for (let v = 0; v < (product.variants || []).length; v++) {
      const imgs = product.variants[v].images || [];
      for (let k = 0; k < imgs.length; k++) {
        await handle(imgs[k], `variants.${v}.images.${k}.url`, `var${v}-img${k}`);
      }
    }

    if (!DRY && Object.keys(sets).length) {
      await Product.updateOne({ _id: product._id }, { $set: sets });
    }
  }

  console.log(`\nMigradas: ${ok} | já no Cloudinary/sem url: ${skipped} | falhas: ${failed.length}`);
  if (failed.length) {
    console.log('\nPrecisam de re-upload manual (Vercel Blob ainda bloqueado ou arquivo removido):');
    console.table(failed.map(({ sku, name, tag, error }) => ({ sku, name, tag, error })));
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
