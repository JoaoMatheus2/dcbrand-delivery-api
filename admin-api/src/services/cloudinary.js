const { v2: cloudinary } = require('cloudinary');

// Configura via CLOUDINARY_URL (cloudinary://API_KEY:API_SECRET@CLOUD_NAME)
// ou pelas 3 variáveis separadas abaixo.
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true
});

const FOLDER = process.env.CLOUDINARY_FOLDER || 'dcbrand/produtos';

// Remove a extensão e caracteres estranhos do nome do arquivo
function baseName(filename = 'imagem') {
  return String(filename)
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .slice(0, 80) || 'imagem';
}

// Envia um Buffer (ou data URI / URL) para o Cloudinary
function uploadImage(source, filename) {
  const options = {
    folder: FOLDER,
    public_id: `${baseName(filename)}-${Date.now()}`,
    resource_type: 'image',
    overwrite: false
  };

  // URL remota ou data URI: upload direto
  if (typeof source === 'string') {
    return cloudinary.uploader.upload(source, options);
  }

  // Buffer: usa stream
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(options, (err, result) =>
      err ? reject(err) : resolve(result)
    );
    stream.end(source);
  });
}

// Entrega otimizada: formato e qualidade automáticos + largura máxima
function optimizedUrl(url, width = 800) {
  if (!url || !url.includes('res.cloudinary.com') || !url.includes('/upload/')) return url;
  return url.replace('/upload/', `/upload/f_auto,q_auto,w_${width}/`);
}

module.exports = { cloudinary, uploadImage, optimizedUrl };
