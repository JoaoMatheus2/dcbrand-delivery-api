const express = require('express');
const orderController = require('../controllers/orderController');

// Montado em /api/admin/orders COM autenticação (ver server.js).
// O webhook do Mercado Pago e o envio do site ficam fora daqui, sem autenticação.
const router = express.Router();

router.get('/', (req, res) => orderController.listOrders(req, res));
router.get('/dashboard/stats', (req, res) => orderController.getDashboardStats(req, res));
router.post('/sync-superfrete', (req, res) => orderController.syncSuperFrete(req, res));
router.post('/superfrete/webhook-setup', (req, res) => orderController.configurarWebhookSuperFrete(req, res));
router.post('/sync-mercadopago', (req, res) => orderController.syncMercadoPago(req, res));
router.get('/:id', (req, res) => orderController.getOrder(req, res));
router.put('/:id/status', (req, res) => orderController.updateOrderStatus(req, res));
router.put('/:id/dados', (req, res) => orderController.corrigirPedido(req, res));
router.post('/:id/superfrete', (req, res) => orderController.criarEnvioSuperFrete(req, res));
router.post('/:id/cancel', (req, res) => orderController.cancelOrder(req, res));
router.post('/', (req, res) => orderController.createOrder(req, res)); // manual / site com token

module.exports = router;
