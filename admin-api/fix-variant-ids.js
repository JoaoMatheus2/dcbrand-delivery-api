#!/usr/bin/env node
/**
 * Script para fixar IDs duplicados de variações no MongoDB
 * Gera IDs únicos para cada variação: var-{timestamp}-{randomString}
 */

require('dotenv').config();
const mongoose = require('mongoose');

const mongoUri = process.env.MONGODB_URI;

if (!mongoUri) {
  console.error('❌ MONGODB_URI não definida no .env');
  process.exit(1);
}

// Conectar ao MongoDB
mongoose.connect(mongoUri)
  .then(() => console.log('✅ Conectado ao MongoDB'))
  .catch(err => {
    console.error('❌ Erro ao conectar:', err);
    process.exit(1);
  });

const Product = require('./src/models/Product');

async function fixVariantIds() {
  try {
    console.log('\n🔧 Iniciando fix de IDs de variações...\n');

    const products = await Product.find({ variants: { $exists: true, $ne: [] } });
    console.log(`📦 Encontrados ${products.length} produtos com variações\n`);

    let totalVariacoes = 0;
    let productsUpdated = 0;

    for (const product of products) {
      // Gerar novo ID para cada variação
      for (let i = 0; i < product.variants.length; i++) {
        const variant = product.variants[i];
        const oldId = variant.id;
        
        // Gerar novo ID único
        const randomSuffix = Math.random().toString(36).substr(2, 9);
        const newId = `var-${Date.now()}-${randomSuffix}-${i}`;
        
        variant.id = newId;
        totalVariacoes++;

        console.log(`  ${product.name} > ${variant.name}`);
        console.log(`    ID novo:  ${newId}`);
      }

      // Usar updateOne para evitar validação completa
      await Product.updateOne(
        { _id: product._id },
        { variants: product.variants }
      );

      productsUpdated++;
      console.log(`  ✅ Produto atualizado\n`);
    }

    console.log('\n' + '='.repeat(50));
    console.log(`✅ FIX CONCLUÍDO!`);
    console.log(`   Produtos: ${productsUpdated}`);
    console.log(`   Variações: ${totalVariacoes}`);
    console.log('='.repeat(50) + '\n');

    process.exit(0);
  } catch (error) {
    console.error('❌ Erro:', error.message);
    process.exit(1);
  }
}

fixVariantIds();