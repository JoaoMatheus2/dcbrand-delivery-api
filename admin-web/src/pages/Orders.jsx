import { useState, useEffect } from 'react'
import { orderService } from '../services/api'
import './Orders.css'

// Página de Pedidos: é aqui que a loja vê O QUE foi comprado em cada pedido
// (produto, variação, quantidade e preço), além de cliente, entrega e pagamento.
const reais = v => `R$ ${(Number(v) || 0).toLocaleString('pt-BR', {
  minimumFractionDigits: 2, maximumFractionDigits: 2
})}`

const PAGAMENTO = {
  approved: '✅ Pago',
  pending: '⏳ Aguardando pagamento',
  processing: '⏳ Em análise',
  rejected: '❌ Recusado',
  refunded: '↩️ Estornado'
}

// Pedidos antigos podem ter sido gravados com outros nomes de campo
function itemNormalizado(item) {
  return {
    nome: item.productName || item.name || item.title || null,
    variacao: item.variantName || item.variant_name || item.color || item.cor || item.size || item.tamanho || null,
    quantidade: Number(item.quantity ?? item.qty ?? item.quantidade) || 1,
    preco: Number(item.finalPrice ?? item.final_price ?? item.price ?? item.unit_price) || 0,
    imagem: item.image || item.picture_url || null
  }
}

export default function Orders() {
  const [orders, setOrders] = useState([])
  const [loading, setLoading] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    loadOrders()
  }, [])

  const loadOrders = async () => {
    try {
      setLoading(true)
      setError('')
      const response = await orderService.list(1, 50)
      setOrders(response.data.orders || [])
    } catch (err) {
      setError('Erro ao carregar pedidos')
      console.error(err)
    } finally {
      setLoading(false)
    }
  }

  // Busca os pagamentos recentes no Mercado Pago: registra pedidos que faltam e
  // completa os itens dos pedidos que chegaram sem o nome dos produtos.
  const handleSync = async () => {
    try {
      setSyncing(true)
      setError('')
      setMessage('')
      const response = await orderService.syncMercadoPago(30)
      const comItens = (response.data.resultados || []).filter(r => r.itens).length
      setMessage(`Sincronização concluída: ${response.data.processados} pagamento(s) verificados, ` +
        `${comItens} pedido(s) com itens identificados.`)
      await loadOrders()
    } catch (err) {
      setError(err.response?.data?.error || 'Erro ao sincronizar com o Mercado Pago')
      console.error(err)
    } finally {
      setSyncing(false)
    }
  }

  return (
    <div className="orders-page">
      <div className="orders-header">
        <h1>🧾 Pedidos</h1>
        <button onClick={handleSync} disabled={syncing} className="btn-sync">
          {syncing ? 'Sincronizando...' : '🔄 Sincronizar com Mercado Pago'}
        </button>
      </div>

      {error && <div className="error-message">{error}</div>}
      {message && <div className="success-message">{message}</div>}

      {loading ? (
        <p>Carregando...</p>
      ) : orders.length === 0 ? (
        <p className="no-data">Nenhum pedido ainda. Use “Sincronizar com Mercado Pago” para buscar vendas recentes.</p>
      ) : (
        <div className="orders-list">
          {orders.map(order => {
            const itens = (order.items || []).map(itemNormalizado)
            const semItens = !itens.length || itens.every(i => !i.nome)
            return (
              <article key={order._id} className="order-card">
                <header className="order-card-header">
                  <div>
                    <strong>Pedido #{order.externalReference || order.orderId}</strong>
                    <span className="order-date">
                      {order.createdAt ? new Date(order.createdAt).toLocaleString('pt-BR') : ''}
                    </span>
                  </div>
                  <div className="order-status">
                    <span>{PAGAMENTO[order.paymentStatus] || order.paymentStatus}</span>
                    <strong>{reais(order.total)}</strong>
                  </div>
                </header>

                <div className="order-items">
                  <h3>📦 O que foi comprado</h3>
                  {semItens ? (
                    <p className="order-items-missing">
                      ⚠️ Itens não informados neste pedido. Clique em “Sincronizar com Mercado Pago”
                      para tentar recuperar os produtos da venda.
                    </p>
                  ) : (
                    <table>
                      <thead>
                        <tr>
                          <th>Produto</th>
                          <th>Qtd</th>
                          <th>Preço</th>
                          <th>Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {itens.map((item, idx) => (
                          <tr key={idx}>
                            <td>
                              {item.imagem && <img src={item.imagem} alt="" className="order-item-img" />}
                              <strong>{item.nome || 'Produto (nome não informado)'}</strong>
                              {item.variacao && <span className="order-item-variant">Variação: {item.variacao}</span>}
                            </td>
                            <td>{item.quantidade}x</td>
                            <td>{reais(item.preco)}</td>
                            <td><strong>{reais(item.preco * item.quantidade)}</strong></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <p className="order-values">
                    Subtotal {reais(order.subtotal)}
                    {order.shipping > 0 && <> · Frete {reais(order.shipping)}</>}
                    {order.discount > 0 && <> · Desconto -{reais(order.discount)}</>}
                    {' '}· <strong>Total {reais(order.total)}</strong>
                  </p>
                </div>

                <div className="order-customer">
                  <p>
                    <strong>{order.customer?.name || 'Cliente'}</strong>
                    {order.customer?.email && <> · {order.customer.email}</>}
                    {order.customer?.phone && <> · {order.customer.phone}</>}
                  </p>
                  {order.shippingAddress?.street && (
                    <p className="order-address">
                      📍 {order.shippingAddress.street}, {order.shippingAddress.number}
                      {order.shippingAddress.complement && `, ${order.shippingAddress.complement}`}
                      {' — '}{order.shippingAddress.neighborhood}, {order.shippingAddress.city}/{order.shippingAddress.state}
                      {' · CEP '}{order.shippingAddress.zipCode}
                      {order.shipping_service_name && <> · {order.shipping_service_name}</>}
                      {order.shipping_tracking && <> · Rastreio {order.shipping_tracking}</>}
                    </p>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}
