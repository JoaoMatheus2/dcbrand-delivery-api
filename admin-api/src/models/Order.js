const mongoose = require('mongoose');

const orderItemSchema = new mongoose.Schema({
  productId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Product'
    // não obrigatório: pedido criado pelo aviso do Mercado Pago pode não ter o id do produto
  },
  productName: String,
  variantId: String,
  variantName: String,
  price: Number,
  discount: Number,
  finalPrice: Number,
  quantity: { type: Number, default: 1 },
  image: String
});

const orderSchema = new mongoose.Schema({
  // Identificação
  orderId: { type: String, unique: true, required: true }, // ID do Mercado Pago
  externalReference: String, // ID único nosso
  
  // Status
  status: {
    type: String,
    enum: ['pending', 'approved', 'completed', 'cancelled', 'refunded'],
    default: 'pending'
  },
  paymentStatus: {
    type: String,
    enum: ['pending', 'processing', 'approved', 'rejected', 'refunded'],
    default: 'pending'
  },
  mpStatus: String,          // status original do Mercado Pago (approved, in_process, ...)
  mpStatusDetail: String,
  stockDecremented: { type: Boolean, default: false }, // estoque já baixado (evita baixar 2x)
  emailsSent: { type: Boolean, default: false },
  
  // Cliente
  customer: {
    name: { type: String, required: true },
    email: { type: String, required: true },
    phone: String,
    cpf: String,
    document: String // número do documento
  },
  
  // Endereço de Entrega
  shippingAddress: {
    street: String,
    number: String,
    complement: String,
    neighborhood: String,
    city: String,
    state: String,
    zipCode: String,
    country: { type: String, default: 'BR' }
  },
  
  // Itens
  items: [orderItemSchema],
  
  // Valores
  subtotal: { type: Number, required: true },
  shipping: { type: Number, default: 0 },
  discount: { type: Number, default: 0 },
  total: { type: Number, required: true },
  
  // Frete
  shipping_method: { type: String, default: 'moto_boy' }, // moto_boy | superfrete | pickup | ...
  shipping_service_id: Number,   // serviço escolhido na cotação: 1 PAC, 2 SEDEX, 17 Mini Envios
  shipping_service_name: String,
  shipping_package: {            // caixa usada na cotação (cm / kg)
    height: Number, width: Number, length: Number, weight: Number
  },
  shipping_id: String, // ID da etiqueta na SuperFrete
  shipping_status: String,       // pending (no carrinho da SuperFrete) | paid | ...
  shipping_label_price: Number,  // custo da etiqueta na SuperFrete
  shipping_label_url: String,    // PDF da etiqueta (quando paga)
  shipping_error: String,        // por que a etiqueta não foi criada/paga
  shipping_created_at: Date,
  shipping_tracking: String, // código de rastreamento
  shipping_tracking_url: String, // página de rastreio (quando postado)
  shipping_last_event: String,   // última movimentação informada pela transportadora
  shipping_events: [{            // histórico do envio (mostrado ao cliente em "Meus pedidos")
    _id: false, at: Date, tipo: String, descricao: String
  }],
  
  // Pagamento
  payment: {
    method: { type: String, enum: ['credit_card', 'debit_card', 'pix', 'boleto'] },
    installments: { type: Number, default: 1 },
    mpPaymentId: String, // ID do Mercado Pago
    mpPreferenceId: String // Preference ID da transação
  },
  
  // Timeline
  createdAt: { type: Date, default: Date.now },
  approvedAt: Date,
  shippedAt: Date,
  deliveredAt: Date,
  cancelledAt: Date,
  
  // Notas
  notes: String,
  adminNotes: String,
  
  // Metadata
  source: { type: String, default: 'website' }, // website | app | manual
  ipAddress: String,
  userAgent: String
}, { timestamps: true });

// Índices para buscas rápidas
orderSchema.index({ externalReference: 1 });
orderSchema.index({ 'payment.mpPaymentId': 1 });
orderSchema.index({ shipping_id: 1 });
orderSchema.index({ 'customer.email': 1 });
orderSchema.index({ status: 1 });
orderSchema.index({ paymentStatus: 1 });
orderSchema.index({ createdAt: -1 });
orderSchema.index({ total: 1 });

module.exports = mongoose.model('Order', orderSchema);