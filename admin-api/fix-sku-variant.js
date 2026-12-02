#!/usr/bin/env node
require('dotenv').config();
const mongoose = require('mongoose');

const mongoUri = process.env.MONGODB_URI;

mongoose.connect(mongoUri)
  .then(() => console.log('✅ Conectado ao MongoDB'))
  .catch(err => {
    console.error('❌ Erro ao conectar:', err);
    process.exit(1);
  });

const Product = require('./src/models/Product');

async function fixSkuVariant() {
  try {
    console.log('\n🔧 Renomeando sku_variant → sku nas variações...\n');

    // Buscar produtos com sku_variant
    const products = await Product.find({ 'variants.sku_variant': { $exists: true } });
    console.log(`📦 Encontrados ${products.length} produtos\n`);

    for (const product of products) {
      for (const variant of product.variants) {
        if (variant.sku_variant && !variant.sku) {
          console.log(`  ${product.name} > ${variant.name}`);
          console.log(`    sku_variant: ${variant.sku_variant}`);
          variant.sku = variant.sku_variant;
          console.log(`    sku (novo): ${variant.sku}`);
        }
      }

      // Usar updateOne para evitar validação
      await Product.updateOne(
        { _id: product._id },
        { variants: product.variants }
      );

      console.log(`  ✅ Produto atualizado\n`);
    }

    console.log('='.repeat(50));
    console.log(`✅ FIX CONCLUÍDO!`);
    console.log('='.repeat(50) + '\n');

    process.exit(0);
  } catch (error) {
    console.error('❌ Erro:', error.message);
    process.exit(1);
  }
}

fixSkuVariant();
