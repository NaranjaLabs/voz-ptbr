# voz-ptbr — webapp

Página estática, **um produto da Naranja Labs**, que roda o nosso modelo de voz
**inteiramente no navegador**: ONNX Runtime Web (WASM; WebGPU fica como
experimental), modelo ONNX int8 (8,6 MB) e o fonemizador `dizione-ptbr-js` —
tudo servido localmente, sem CDN nem backend. Um service worker (`public/sw.js`)
guarda a página e os assets: depois da primeira visita (≈30 MB), abre e
sintetiza **offline**.

No ar em https://ygcdlm34vrxzorb2xik1insl.147.93.32.179.sslip.io
(código em https://github.com/NaranjaLabs/voz-ptbr, deploy pelo Coolify).

## Rodar localmente

```bash
python3 -m http.server 8765 --directory public
# abra http://127.0.0.1:8765/          (WebGPU se disponível, senão WASM)
# abra http://127.0.0.1:8765/?provider=wasm   (força CPU)
```

## Estrutura

- `public/index.html`, `public/styles.css`, `public/app.js` — interface (pt-BR, identidade Naranja Labs).
- `public/worker.js` — carrega fonemizador + modelo e sintetiza por frase (Web Worker).
- `public/sw.js` — service worker (cache offline de tudo; suba `CACHE_VERSION` ao mudar arquivos).
- `public/tokens.js`, `public/player.js` — tokenização e reprodução contínua (gapless).
- `public/assets/marca/` — logo e favicon da Naranja Labs.
- `public/assets/model.onnx` + `model.json` — o modelo (int8) e metadados.
- `public/assets/dizione/` — fonemizador pt-BR (dizione-ptbr-js) + dados.
- `public/assets/ort/` — ONNX Runtime Web 1.22.0 (WebGPU/WASM).
- `Dockerfile`, `nginx.conf` — imagem nginx alpine com gzip e cache.

## Medido (Chrome headless, Mac M4)

- **WASM (padrão):** frase de 5,61 s em ~154–181 ms → **31–36× tempo real**; 3,95 s em ~113 ms.
- **WebGPU (experimental, `?provider=webgpu`):** com o modelo int8 o ORT Web devolve
  áudio errado (correlação ~0 com o WASM em "Oi!", pico 0.99) e foi mais lento aqui —
  por isso o padrão é WASM. Com o modelo fp32 o WebGPU deve funcionar; fica para depois.
- Pedidos de fala são enfileirados (dois `speak` simultâneos quebram a sessão ONNX).

## Créditos

Ver `NOTICE`. tiny-voca e tiny-voca-ptbr (Apache-2.0), dizione-ptbr-js
(Apache-2.0 + léxico CC-BY-4.0), ONNX Runtime Web (MIT).
