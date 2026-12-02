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

async function generateVariantSkus() {
  try {
    console.log('\n🔧 Gerando SKUs para variações...\n');

    const products = await Product.find({ variants: { $exists: true, $ne: [] } });
    console.log(`📦 Encontrados ${products.length} produtos\n`);

    let totalVariacoes = 0;
    let productsUpdated = 0;

    for (const product of products) {
      let hasChanges = false;

      for (let i = 0; i < product.variants.length; i++) {
        const variant = product.variants[i];

        // Se não tem sku, gera um
        if (!variant.sku) {
          // Formato: {productSku}-{index}
          const generatedSku = `${product.sku}-${i}`;
          variant.sku = generatedSku;
          hasChanges = true;
          totalVariacoes++;

          console.log(`  ${product.name} > ${variant.name}`);
          console.log(`    SKU gerado: ${generatedSku}`);
        }
      }

      if (hasChanges) {
        // Usar updateOne para evitar validação completa
        await Product.updateOne(
          { _id: product._id },
          { variants: product.variants }
        );

        productsUpdated++;
        console.log(`  ✅ Produto atualizado\n`);
      }
    }

    console.log('='.repeat(50));
    console.log(`✅ CONCLUSÃO!`);
    console.log(`   Produtos atualizados: ${productsUpdated}`);
    console.log(`   Variações com SKU gerado: ${totalVariacoes}`);
    console.log('='.repeat(50) + '\n');

    process.exit(0);
  } catch (error) {
    console.error('❌ Erro:', error.message);
    process.exit(1);
  }
}

generateVariantSkus();
