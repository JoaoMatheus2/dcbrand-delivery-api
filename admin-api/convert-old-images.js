const mongoose = require('mongoose');
require('dotenv').config();
const Product = require('./src/models/Product');

(async () => {
  try {
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('Conectado ao banco...');
    
    const products = await Product.find({
      'images.url': { $regex: '/api/public/photos' }
    });
    
    console.log(`Encontrados ${products.length} produtos com imagens antigas`);
    
    for (let product of products) {
      let updated = false;
      
      for (let img of product.images) {
        if (img.url.includes('/api/public/photos')) {
          // Extrai o key
          const match = img.url.match(/key=([^&]+)/);
          if (match) {
            const key = match[1];
            // Monta a URL do Vercel Blob (assumindo que o arquivo tá lá)
            img.url = `https://vsq2ooze5dsmioyd.public.blob.vercel-storage.com/${key}`;
            updated = true;
            console.log(`✅ ${product.name}: converteu imagem`);
          }
        }
      }
      
      if (updated) {
        await product.save();
      }
    }
    
    console.log('Conversão concluída!');
    process.exit(0);
  } catch (error) {
    console.error('Erro:', error);
    process.exit(1);
  }
})();