# Migração Vercel Blob → Cloudinary

1. Crie conta em cloudinary.com (plano free) e copie Cloud name, API Key e API Secret.
2. Na Vercel (projeto admin-api) → Settings → Environment Variables, adicione:
   CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET (e opcional CLOUDINARY_FOLDER).
   Pode remover BLOB_READ_WRITE_TOKEN depois de migrar tudo.
3. Copie os arquivos desta pasta para o repo (mesmos caminhos), rode `npm install` em admin-api
   e faça deploy.
4. Local, com .env preenchido (MONGODB_URI + Cloudinary):
   `npm run migrate:images -- --dry-run`  (confere)
   `npm run migrate:images`               (migra)
5. Quem falhar no relatório final: re-upload pelo painel admin (/upload-image) ou pelo
   upload-imagens-dcbrand.ps1 com as fotos originais.
