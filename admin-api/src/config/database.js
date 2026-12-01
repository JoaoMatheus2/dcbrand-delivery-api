const mongoose = require('mongoose');

// No Vercel cada chamada pode cair numa instância nova: guarda a conexão e,
// se falhar, NÃO derruba o processo (process.exit derrubava a função inteira,
// inclusive login e o aviso do Mercado Pago, com FUNCTION_INVOCATION_FAILED).
let conexao = null;

function connectDB() {
  if (mongoose.connection.readyState === 1) return Promise.resolve(mongoose.connection);
  if (conexao) return conexao;
  if (!process.env.MONGODB_URI) {
    return Promise.reject(new Error('MONGODB_URI não configurada no Vercel'));
  }
  conexao = mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 })
    .then(conn => {
      console.log(`✅ MongoDB conectado: ${conn.connection.host}`);
      return conn.connection;
    })
    .catch(error => {
      conexao = null; // tenta de novo na próxima chamada
      console.error(`❌ Erro ao conectar MongoDB: ${error.message}`);
      throw error;
    });
  return conexao;
}

module.exports = connectDB;
