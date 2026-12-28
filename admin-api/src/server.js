const express = require('express');
const cors = require('cors');
require('dotenv').config();
const connectDB = require('./config/database');
const authRoutes = require('./routes/auth');
const authenticate = require('./middleware/authenticate');
require('./jobs/scheduledTasks');

const app = express();

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

// Middleware
// app.use(cors({
//   origin: process.env.CORS_ORIGIN?.split(',') || '*'
// }));
// guarda o corpo bruto: a assinatura do aviso da SuperFrete é calculada sobre ele
app.use(express.json({ limit: '50mb', verify: (req, res, buf) => { req.rawBody = buf; } }));

// Conectar banco (sem derrubar a função se falhar)
connectDB().catch(() => {});

// Rotas que usam o banco esperam a conexão; se o banco estiver fora, responde 503 com o motivo
const SEM_BANCO = ['/', '/health', '/api/admin/auth/login'];
app.use(async (req, res, next) => {
  if (SEM_BANCO.includes(req.path)) return next();
  try {
    await connectDB();
    next();
  } catch (e) {
    res.status(503).json({ error: 'Banco de dados indisponível', detalhe: e.message });
  }
});

// ============================================
// ROUTES
// ============================================

app.use('/api/admin/auth', authRoutes);
app.use('/api/admin/products', require('./routes/products'));
// Rotas de Pedidos
const orderRoutes = require('./routes/orders');
// Aviso do Mercado Pago (SEM auth: o pagamento é conferido direto na API do Mercado Pago)
app.post('/api/admin/orders/webhook', (req, res) => {
  require('./webhook/mercadoPagoWebhook')(req, res);
});

// Aviso da SuperFrete (SEM auth: conferido pela assinatura X-ME-Signature)
app.post('/api/superfrete/webhook', (req, res) => {
  require('./webhook/superFreteWebhook')(req, res);
});

// "Meus pedidos" do site (SEM auth): status, rastreio e etapas da entrega.
// Precisa do id do pedido (UUID gerado pelo site) + e-mail do cliente; os dois têm que bater.
app.get('/api/store/orders/:ref', async (req, res) => {
  try {
    const Order = require('./models/Order');
    const { pedidoParaCliente } = require('./services/superFrete');
    const email = String(req.query.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ success: false, error: 'Informe o e-mail do cliente (?email=)' });
    const order = await Order.findOne({ externalReference: String(req.params.ref) });
    if (!order || String(order.customer?.email || '').trim().toLowerCase() !== email) {
      return res.status(404).json({ success: false, error: 'Pedido não encontrado' });
    }
    res.json({ success: true, data: pedidoParaCliente(order) });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Envio do pedido pelo site no momento da compra (SEM auth). Só cria/atualiza pedido
// "aguardando pagamento"; nunca aprova — quem aprova é o aviso do Mercado Pago.
app.post('/api/store/orders', async (req, res) => {
  try {
    const orderController = require('./controllers/orderController');
    const order = await orderController.upsertPedidoDoSite({ ...req.body, source: 'website' }, req);
    res.status(201).json({ success: true, order_id: order.externalReference, status: order.status,
                           paymentStatus: order.paymentStatus });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
});

// 🔍 NOVO: Listar pedidos do cliente por email (SEM auth - para Lovable recuperar pedidos salvos)
app.get('/api/store/orders', async (req, res) => {
  try {
    const orderController = require('./controllers/orderController');
    await orderController.listOrdersByEmail(req, res);
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ✏️ NOVO: Atualizar items de um pedido (SEM auth - para Lovable corrigir pedidos sem items)
app.put('/api/store/orders/:orderId/items', async (req, res) => {
  try {
    const orderController = require('./controllers/orderController');
    await orderController.updateOrderItems(req, res);
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ✅ NOVO: POST /api/admin/orders SEM auth (para o Lovable criar pedidos)
app.post('/api/admin/orders', async (req, res) => {
  try {
    const orderController = require('./controllers/orderController');
    const order = await orderController.upsertPedidoDoSite({ ...req.body, source: 'website' }, req);
    res.status(201).json({ success: true, order_id: order.externalReference, status: order.status,
                           paymentStatus: order.paymentStatus });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
});

app.use('/api/admin/orders', authenticate, orderRoutes); // COM AUTH

// ============================================
// HEALTH CHECK
// ============================================

app.get('/health', async (req, res) => {
  let banco = 'conectado';
  try { await connectDB(); } catch (e) { banco = `erro: ${e.message}`; }
  const tem = k => Boolean((process.env[k] || '').trim());
  res.json({
    status: 'ok',
    server: 'admin-api',
    banco,
    config: {
      JWT_SECRET: tem('JWT_SECRET'),
      MERCADO_PAGO_ACCESS_TOKEN: tem('MERCADO_PAGO_ACCESS_TOKEN'),
      ADMIN_EMAIL: tem('ADMIN_EMAIL'), // sem isso a loja não recebe o aviso de nova venda
      EMAIL: tem('SENDGRID_API_KEY') || (tem('EMAIL_USER') && tem('EMAIL_PASS')),
      SUPERFRETE_API_KEY: tem('SUPERFRETE_API_KEY'),
      SUPERFRETE_REMETENTE_NOME: tem('SUPERFRETE_REMETENTE_NOME')
    },
    deploy: process.env.VERCEL_GIT_COMMIT_SHA ? process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7) : null,
    timestamp: new Date().toISOString()
  });
});

app.get('/', (req, res) => {
  res.json({
    message: 'DC Brand Admin API',
    version: '1.0.0',
    status: 'running'
  });
});

// ============================================
// PRODUTOS PÚBLICOS (sem auth - pra Lovable)
// ============================================

app.get('/api/products', async (req, res) => {
  try {
    const Product = require('./models/Product');
    const page = req.query.page || 1;
    const limit = req.query.limit || 100;

    const products = await Product.find({ active: true })
      .limit(limit * 1)
      .skip((page - 1) * limit);

    res.json({
      success: true,
      total: products.length,
      page,
      products
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// FOTOS PÚBLICAS (redirect pra Vercel Blob)
// ============================================

app.get('/api/public/photos', async (req, res) => {
  try {
    const { key } = req.query;

    if (!key) {
      return res.status(400).json({ error: 'key é obrigatório' });
    }

    const Product = require('./models/Product');

    // Procura em todos os produtos
    const products = await Product.find({});

    for (let product of products) {
      for (let image of product.images) {
        if (image.url.includes(key)) {
          // Se é Vercel Blob direto, redireciona
          if (image.url.startsWith('https://')) {
            return res.redirect(image.url);
          }
          // Se é old format, retorna a URL do Vercel Blob (se existir)
          return res.status(404).json({ error: 'Imagem antiga - faça reupload' });
        }
      }
    }

    res.status(404).json({ error: 'Imagem não encontrada' });
  } catch (error) {
    console.error('Erro ao buscar foto:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// 404 HANDLER
// ============================================

app.get('*', (req, res) => {
  res.status(404).json({
    error: 'Rota não encontrada',
    path: req.path
  });
});

// ============================================
// ERROR HANDLER
// ============================================

app.use((err, req, res, next) => {
  console.error('Erro não capturado:', err);
  res.status(500).json({
    error: 'Erro interno do servidor',
    message: process.env.NODE_ENV === 'development' ? err.message : 'Erro'
  });
});



// ============================================
// START SERVER
// ============================================

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`\n🚀 DC Brand Admin API rodando na porta ${PORT}`);
  console.log(`Ambiente: ${process.env.NODE_ENV || 'development'}`);
  console.log(`Endpoints:`);
  console.log(`   GET  /health`);
  console.log(`   GET  /api/admin/products`);
  console.log(`   POST /api/admin/products`);
  console.log(`   GET  /api/admin/products/:id`);
  console.log(`   PUT  /api/admin/products/:id`);
  console.log(`   DELETE /api/admin/products/:id`);
  console.log(`   POST /api/admin/products/:id/variants`);
  console.log(`   PUT  /api/admin/products/:id/variants/:variantId/stock\n`);
});

module.exports = app;