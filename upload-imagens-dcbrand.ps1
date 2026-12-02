#!/usr/bin/env powershell
# Script de Upload de Imagens para DC Brand Admin API

# ====================================
# 1. PEGA TOKEN
# ====================================
Write-Host "🔑 Fazendo login..." -ForegroundColor Cyan

$loginResponse = Invoke-WebRequest -Uri "https://dcbrand-api.vercel.app/api/admin/auth/login" `
  -Method POST `
  -ContentType "application/json" `
  -Body '{"email":"admin@dcbrand.com","password":"123456"}'

$loginData = $loginResponse.Content | ConvertFrom-Json
$token = $loginData.token

if (-not $token) {
  Write-Host "❌ Erro ao fazer login!" -ForegroundColor Red
  exit 1
}

Write-Host "✅ Login realizado com sucesso!" -ForegroundColor Green
Write-Host "Token: $($token.Substring(0, 20))..." -ForegroundColor Yellow

# ====================================
# 2. MAPEAR SKU PARA PRODUCT ID
# ====================================
Write-Host "`n📦 Buscando produtos..." -ForegroundColor Cyan

$headers = @{ Authorization = "Bearer $token" }
$productsResponse = Invoke-WebRequest -Uri "https://dcbrand-api.vercel.app/api/admin/products?limit=100" `
  -Headers $headers

$productsData = $productsResponse.Content | ConvertFrom-Json
$skuMap = @{}

foreach ($product in $productsData.products) {
  $skuMap[$product.sku] = $product._id
  Write-Host "  SKU $($product.sku) → ID $($product._id)" -ForegroundColor Gray
}

Write-Host "✅ $($productsData.products.Count) produtos encontrados!" -ForegroundColor Green

# ====================================
# 3. FAZER UPLOAD DAS IMAGENS
# ====================================
Write-Host "`n📸 Fazendo upload de imagens..." -ForegroundColor Cyan

$fotoDir = "C:\Users\joao.franca\Downloads\produtos_fotos"
$imagens = Get-ChildItem -Path $fotoDir -Filter "*.jpeg"

if ($imagens.Count -eq 0) {
  Write-Host "❌ Nenhuma imagem encontrada em $fotoDir" -ForegroundColor Red
  exit 1
}

Write-Host "Encontradas $($imagens.Count) imagens" -ForegroundColor Yellow

foreach ($img in $imagens) {
  $skuName = $img.BaseName # Ex: "50593"
  Write-Host "`n📤 Processando: $($img.Name)" -ForegroundColor Cyan
  
  # Verificar se SKU existe no banco
  if (-not $skuMap.ContainsKey($skuName)) {
    Write-Host "  ⚠️  SKU $skuName não encontrado no banco. Pulando..." -ForegroundColor Yellow
    continue
  }
  
  $productId = $skuMap[$skuName]
  
  # Converter imagem para base64
  try {
    $fileBytes = [System.IO.File]::ReadAllBytes($img.FullName)
    $base64 = [System.Convert]::ToBase64String($fileBytes)
    $filename = "dcbrand-$skuName-$(Get-Date -Format 'yyyyMMddHHmmss').jpeg"
    
    Write-Host "  ✓ Convertida para base64 ($($img.Length) bytes)" -ForegroundColor Gray
    
    # Fazer upload
    $uploadBody = @{
      base64 = $base64
      filename = $filename
      productId = $productId
      alt = "Produto $skuName - DC Brand"
    } | ConvertTo-Json
    
    $uploadResponse = Invoke-WebRequest -Uri "https://dcbrand-api.vercel.app/api/admin/products/upload-image" `
      -Method POST `
      -Headers $headers `
      -ContentType "application/json" `
      -Body $uploadBody
    
    $uploadData = $uploadResponse.Content | ConvertFrom-Json
    
    if ($uploadData.success) {
      Write-Host "  ✅ Upload realizado!" -ForegroundColor Green
      Write-Host "     URL: $($uploadData.image.url)" -ForegroundColor Green
    } else {
      Write-Host "  ❌ Erro no upload: $($uploadData.error)" -ForegroundColor Red
    }
  } catch {
    Write-Host "  ❌ Erro ao processar: $($_.Exception.Message)" -ForegroundColor Red
  }
  
  # Pequeno delay pra não sobrecarregar
  Start-Sleep -Milliseconds 500
}

Write-Host "`n✅ Upload completo!" -ForegroundColor Green
