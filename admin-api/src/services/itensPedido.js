// admin-api/src/services/itensPedido.js
// Normaliza os itens do pedido para o formato gravado no banco (models/Order.js).
//
// Por que isso existe: o site (Lovable), a API de pagamento e o Mercado Pago usam
// nomes de campo diferentes para a mesma coisa (name/title/productName,
// price/unit_price/finalPrice, variant/color/size...). Sem normalizar, o Mongoose
// descarta os campos que ele não conhece e o pedido fica sem o nome do produto —
// era por isso que a loja recebia o pedido sem saber o que foi comprado.

// Nomes genéricos que não dizem o que foi comprado
const NOMES_GENERICOS = new Set([
  'produto', 'produtos', 'item', 'itens',
  'produto dc brand', 'produtos dc brand', 'compra dc brand', 'dc brand'
]);

function texto(v) {
  if (v == null) return undefined;
  const s = String(v).trim();
  return s || undefined;
}

function numero(v) {
  if (v == null || v === '') return undefined;
  // aceita "134,90" e "R$ 134,90" além de número
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^\d,.-]/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}

function ehNomeGenerico(nome) {
  return !nome || NOMES_GENERICOS.has(String(nome).trim().toLowerCase());
}

// Variação pode vir como texto, objeto, ou campos separados (cor/tamanho/tom)
function nomeVariacao(i) {
  const partes = [
    texto(i.variantName) || texto(i.variant_name) || texto(i.variation_name) ||
      texto(i.variation) || (typeof i.variant === 'string' ? texto(i.variant) : undefined) ||
      texto(i.variant?.name) || texto(i.selected_variant?.name) || texto(i.selectedVariant?.name),
    texto(i.color) || texto(i.cor) || texto(i.shade) || texto(i.tom),
    texto(i.size) || texto(i.tamanho)
  ].filter(Boolean);
  // remove duplicatas mantendo a ordem
  return [...new Set(partes)].join(' / ') || undefined;
}

function imagem(i) {
  const img = i.image || i.image_url || i.picture_url || i.thumbnail ||
    i.product?.image || i.product?.images?.[0]?.url || i.images?.[0]?.url || i.images?.[0];
  return texto(typeof img === 'string' ? img : img?.url);
}

/** Um item em qualquer formato conhecido -> formato do banco. */
function normalizarItem(i) {
  if (!i || typeof i !== 'object') return null;
  const preco = numero(i.price ?? i.unit_price ?? i.base_price ?? i.preco ?? i.product?.price ?? i.product?.base_price);
  const precoFinal = numero(
    i.finalPrice ?? i.final_price ?? i.sale_price ?? i.discounted_price ?? i.preco_final
  ) ?? preco;
  const nome = texto(
    i.productName || i.product_name || i.name || i.title || i.nome ||
    i.product?.name || i.product?.title
  );
  const item = {
    productId: texto(i.productId || i.product_id || i.product?.id || i.product?._id || i.id || i.sku),
    variantId: texto(
      i.variantId || i.variant_id || i.variation_id ||
      i.variant?.id || i.variant?._id || i.selected_variant?.id || i.selectedVariant?.id
    ),
    productName: ehNomeGenerico(nome) ? undefined : nome,
    variantName: nomeVariacao(i),
    price: preco ?? precoFinal,
    discount: numero(i.discount ?? i.desconto),
    finalPrice: precoFinal,
    quantity: Math.max(1, Math.round(numero(i.quantity ?? i.qty ?? i.quantidade ?? i.qtd) || 1)),
    image: imagem(i)
  };
  Object.keys(item).forEach(k => item[k] === undefined && delete item[k]);
  return item;
}

/** Lista de itens (aceita também o carrinho em outros nomes de campo do corpo). */
function normalizarItens(itens) {
  if (!Array.isArray(itens)) return [];
  return itens.map(normalizarItem).filter(Boolean);
}

function itensDoCorpo(body) {
  if (!body || typeof body !== 'object') return [];
  const bruto = body.items || body.cart_items || body.cart || body.order_items || body.produtos;
  return normalizarItens(bruto);
}

// Itens que são cobrança, não produto (a preferência do MP inclui frete/taxa como item)
function ehCobranca(item) {
  return /^(frete|taxa de cart[aã]o|entrega)\b/i.test(item?.productName || '');
}

/** Só os produtos comprados, sem frete/taxa (se sobrar algum). */
function apenasProdutos(itens) {
  const produtos = (itens || []).filter(i => !ehCobranca(i));
  return produtos.length ? produtos : (itens || []);
}

/** O item já diz o que foi comprado? */
function itemCompleto(item) {
  return Boolean(item && !ehNomeGenerico(item.productName));
}

function itensCompletos(itens) {
  return Array.isArray(itens) && itens.length > 0 && itens.every(itemCompleto);
}

/**
 * Completa os itens atuais com os itens vindos de outra fonte (ex.: pagamento do
 * Mercado Pago), sem apagar o que já está certo. Devolve true se mudou algo.
 * Casa por productId/variantId quando dá; senão, pela posição na lista.
 */
function repararItens(atuais, fonte) {
  const novos = apenasProdutos(normalizarItens(fonte));
  if (!novos.length) return { itens: atuais || [], mudou: false };
  const base = apenasProdutos(normalizarItens(atuais));

  if (!base.length || (!itensCompletos(base) && itensCompletos(novos) && novos.length >= base.length)) {
    const mudou = JSON.stringify(base) !== JSON.stringify(novos);
    return { itens: mudou ? novos : base, mudou };
  }

  let mudou = false;
  const itens = base.map((item, idx) => {
    const par = novos.find(n =>
      (item.productId && n.productId && String(item.productId) === String(n.productId) &&
        (!item.variantId || !n.variantId || String(item.variantId) === String(n.variantId)))
    ) || novos[idx];
    if (!par) return item;
    const completo = { ...item };
    for (const k of ['productId', 'variantId', 'productName', 'variantName', 'price', 'finalPrice', 'image']) {
      const atual = completo[k];
      const faltando = atual === undefined || atual === null || atual === '' ||
        (k === 'productName' && ehNomeGenerico(atual)) ||
        ((k === 'price' || k === 'finalPrice') && !Number(atual));
      if (faltando && par[k] !== undefined) {
        completo[k] = par[k];
        mudou = true;
      }
    }
    return completo;
  });
  return { itens, mudou };
}

/** Resumo curto para assunto de e-mail / listagem: "2x Gloss KIKO (33), 1x Batom" */
function resumoItens(itens, limite = 120) {
  const partes = apenasProdutos(normalizarItens(itens))
    .filter(itemCompleto)
    .map(i => `${i.quantity}x ${i.productName}${i.variantName ? ` (${i.variantName})` : ''}`);
  if (!partes.length) return '';
  const txt = partes.join(', ');
  return txt.length > limite ? `${txt.slice(0, limite - 1)}…` : txt;
}

module.exports = {
  normalizarItem,
  normalizarItens,
  itensDoCorpo,
  apenasProdutos,
  ehNomeGenerico,
  itemCompleto,
  itensCompletos,
  repararItens,
  resumoItens
};
