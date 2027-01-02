# laranja-voz

Página estática, **um produto da Naranja Labs**, que roda o nosso modelo de voz
**inteiramente no navegador**: ONNX Runtime Web (WASM; WebGPU fica como
experimental), modelo ONNX int8 (8,6 MB) e o fonemizador `dizione-ptbr-js` —
tudo servido localmente, sem CDN nem backend. Um service worker (`sw.js`)
guarda a página e os assets: depois da primeira visita (≈30 MB), abre e
sintetiza **offline**.

No ar em **https://laranja-voz.naranjalabs.dev** — Cloudflare **Workers (Static
Assets)**, domínio próprio e certificado automáticos, deploy direto dos arquivos
estáticos da raiz deste repositório (sem nginx, sem Docker, sem VPS). Código em
https://github.com/NaranjaLabs/laranja-voz.

## Rodar localmente

```bash
python3 -m http.server 8765          # na raiz deste repositório (ou de webapp/ no estudo)
# abra http://127.0.0.1:8765/
# abra http://127.0.0.1:8765/?provider=webgpu   (WebGPU experimental)
```

## Publicar (Cloudflare Workers, wrangler)

```bash
wrangler deploy        # usa wrangler.jsonc: assets da raiz + rota laranja-voz.naranjalabs.dev (custom domain)
```

O domínio e o certificado são provisionados pelo próprio Cloudflare no deploy
(`routes[].custom_domain`).

## Estrutura (raiz do repositório = raiz do site)

- `index.html`, `styles.css`, `app.js` — interface (pt-BR, identidade Naranja Labs).
- `worker.js` — carrega fonemizador + modelo e sintetiza por frase (Web Worker).
- `sw.js` — service worker (cache offline de tudo; suba `CACHE_VERSION` ao mudar arquivos).
- `tokens.js`, `player.js` — tokenização e reprodução contínua (gapless).
- `assets/model.onnx` + `model.json` — o modelo (int8) e metadados.
- `assets/dizione/` — fonemizador pt-BR (dizione-ptbr-js) + dados.
- `assets/ort/` — ONNX Runtime Web 1.22.0 (WebGPU/WASM).
- `assets/marca/` — logo e favicon da Naranja Labs.
- `wrangler.jsonc`, `.assetsignore` — config do Cloudflare Workers (assets da raiz, domínio próprio).

## Medido (Chrome headless, Mac M4)

- **WASM (padrão):** frase de 5,61 s em ~154–181 ms → **31–36× tempo real**; 3,95 s em ~113 ms.
- **WebGPU (experimental, `?provider=webgpu`):** com o modelo int8 o ORT Web devolve
  áudio errado (correlação ~0 com o WASM em "Oi!", pico 0.99) e foi mais lento aqui —
  por isso o padrão é WASM. Com o modelo fp32 o WebGPU deve funcionar; fica para depois.
- Pedidos de fala são enfileirados (dois `speak` simultâneos quebram a sessão ONNX).

## Créditos

Ver `NOTICE`. tiny-voca e tiny-voca-ptbr (Apache-2.0), dizione-ptbr-js
(Apache-2.0 + léxico CC-BY-4.0), ONNX Runtime Web (MIT).
