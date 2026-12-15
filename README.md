# My Little Pier · API

Backend em NestJS com PostgreSQL e Prisma. O jogador entra pelo Google Play Games ou Apple Game Center, consulta o perfil e compra melhorias com moedas. A API também recebe compras de pacotes de gemas e recompensas de anúncios. Cada instalação desta API usa seu próprio banco, segredo JWT e credenciais de plataforma.

## Rodar localmente

Use Node.js 22.12 ou superior da série 22 e um banco PostgreSQL vazio dedicado ao jogo.

```sh
npm ci
cp .env.example .env
openssl rand -hex 32
```

Coloque o valor gerado em `JWT_SECRET` e a conexão do banco em `DATABASE_URL`. Para Android, preencha `GOOGLE_PLAY_GAMES_CLIENT_ID` e `GOOGLE_PLAY_GAMES_CLIENT_SECRET` com o cliente OAuth **Web** associado ao Play Games de `com.kumagames.mylittlepier`. No iOS, `APPLE_GAMECENTER_BUNDLE_ID` deve coincidir com o bundle assinado. O valor no exemplo é o do projeto Unity, `com.fishia.mylittlepier`.

```sh
npm run prisma:generate
npm run prisma:deploy
npm run start:dev
```

A API atende em `http://localhost:3000`. No emulador Android, o host é `10.0.2.2`. Para publicar na Vercel, crie um projeto para este repositório e configure as variáveis por ambiente. Use um banco próprio também para previews. O comando `vercel-build` gera o cliente Prisma, aplica as migrações e compila a API.

## Contrato para o Unity

As chamadas com sessão usam `Authorization: Bearer <accessToken>`. Nos dois logins, a primeira chamada cria a conta. O próximo login com a mesma identidade recupera o mesmo `playerId`. Google e Apple têm contas independentes nesta versão. O Play Games fornece o nome público e o avatar a cada login. A conta Apple pode usar o campo opcional `name` na criação.

| Rota | Entrada | Resposta |
| --- | --- | --- |
| `POST /users/google` | `authToken` com o código de acesso ao servidor fornecido pelo Play Games | `playerId`, `accessToken`, `expiresIn`, `refreshToken`, `refreshExpiresAt`, `refreshExpiresIn` |
| `POST /users/apple` | `playerId` com o `teamPlayerID`, `publicKeyUrl`, `signature` e `salt` em Base64, `timestamp` em milissegundos | Mesmos campos do login Google |
| `POST /auth/refresh` | `refreshToken` | Novos tokens e prazos de expiração |
| `POST /auth/logout` | Com sessão, envie `refreshToken` do aparelho ou `allDevices: true` | HTTP 204. O token de acesso expira no prazo original |
| `GET /users/me` | Sessão | `id`, `name`, `createdAt`, `coins`, `gems` e `ownedItemIds` |
| `GET /shop` | Sessão | Lista de produtos com `itemId`, `category`, `priceCoins` e `requires` |
| `POST /shop/buy` | Sessão e corpo como `{"itemId":"large_basket"}` | `status`, `itemId`, `pricePaid` e saldo restante em `coins` |
| `GET /health` | Pública | Estado e tempo de atividade do processo |

O cliente deve guardar o novo refresh token a cada renovação. Reapresentar um token já utilizado revoga a família daquela sessão. O verificador do Game Center baixa o certificado indicado pelo GameKit e confere sua validade e assinatura com a autoridade DigiCert usada pela Apple. Se a Apple trocar de autoridade emissora, atualize o certificado em `src/modules/auth/providers/gamecenter-issuer.ts`. [Verificação de identidade no GameKit](https://developer.apple.com/documentation/gamekit/gklocalplayer/fetchitems(foridentityverificationsignature:))

## Loja e progresso

O perfil começa com zero moedas. A loja usa os cinco produtos, preços e pré-requisitos da bancada do Unity. O servidor debita as moedas e grava a melhoria na mesma transação. Saldo insuficiente retorna 400, produto desconhecido retorna 404 e uma compra repetida ou bloqueada por pré-requisito retorna 409. Se a conexão cair após confirmar a compra, consulte `GET /users/me` para recuperar o saldo e as melhorias.

O jogo atual ganha moedas no aparelho. Para ativar compras online, falta integrar o cliente e registrar no servidor os créditos por venda de pescado e entrega de encomendas, com um identificador por operação para evitar crédito duplicado em uma reconexão. A importação do save existente também precisa de uma regra para conciliar moedas e melhorias entre aparelhos.

## Compras nas lojas e anúncios

O catálogo público em `GET /iap/google/catalog` devolve os IDs e quantidades habilitados. O preço localizado vem da Play no aparelho. Cadastre os produtos reais do jogo em `GemPackDefinition` pelo Prisma Studio, um registro por plataforma (`APPLE` ou `GOOGLE`), com o `productId` da loja, a quantidade de `gems` e `isEnabled`. Os três pacotes Android usam os sufixos `pack.10g`, `pack.60g` e `pack.300g` sob `com.kumagames.mylittlepier`. Configure pacotes consumíveis de uma unidade por transação. As gemas ficam em saldo separado das moedas da bancada. Por padrão, os recibos de sandbox ficam registrados com crédito zero. Use `IAP_CREDIT_SANDBOX=true` no ambiente de testes para exercitar o crédito.

| Rota | Quem envia | Uso |
| --- | --- | --- |
| `POST /iap/apple/verify` | Unity, com JWT | Envia `transactionId`. O StoreKit deve receber o UUID do jogador em `appAccountToken` ao iniciar a compra. |
| `POST /iap/google/verify` | Unity, com JWT | Envia `productId` e `purchaseToken`. Configure `obfuscatedAccountId` com o UUID do jogador ao abrir o Play Billing. |
| `POST /iap/apple/notifications/production` | App Store Connect | Recebe `signedPayload` das notificações V2 de produção. |
| `POST /iap/apple/notifications/sandbox` | App Store Connect | Recebe notificações V2 de sandbox, incluindo TestFlight. |
| `POST /iap/google/rtdn` | Google Cloud Pub/Sub | Push autenticado com o envelope padrão. Ative notificações de produtos avulsos na Play Console. |
| `GET /rewards/admob/ssv` | AdMob | Retorno de verificação de anúncio recompensado. No SDK, defina `user_id` como o UUID do jogador. |

Nas duas rotas de verificação, a resposta contém `status`, `productId`, `gemsGranted`, `gems` e `coins`. O servidor valida a compra na loja, confere a conta e registra o crédito uma vez, mesmo quando o webhook e o Unity confirmam a mesma compra. Um reembolso retira as gemas concedidas e pode deixar o saldo negativo.

**Apple.** Cadastre as duas URLs HTTPS no App Store Connect. Configure o ID numérico do app, bundle ID, emissor, ID da chave e chave privada de compras no ambiente. O backend valida a assinatura Apple e separa produção de sandbox. [App Store Server Notifications](https://developer.apple.com/documentation/appstoreservernotifications)

**Google Play.** Dê à conta de serviço de compras acesso ao app na Play Console e configure o JSON da credencial no ambiente. Na assinatura push, configure uma conta de serviço para assinar o token OIDC e a audiência esperada em `GOOGLE_RTDN_AUDIENCE`. O e-mail dessa conta deve coincidir com `GOOGLE_RTDN_PUSH_SERVICE_ACCOUNT`. [Notificações da Google Play](https://developer.android.com/google/play/billing/rtdn-reference)

**AdMob.** Ao criar o bloco, teste a URL SSV com o campo User ID vazio. O servidor confirma o callback assinado sem conceder moedas. Configure a URL SSV em cada unidade recompensada e liste seus IDs numéricos em `ADMOB_REWARDED_AD_UNITS`, separados por vírgula. O backend confere a assinatura do Google e a unidade antes do crédito. O bloco do My Little Pier concede duas gemas por vídeo na versão 2.0 e cinco iscas na 1.9. Cada `transaction_id` pode gerar um único crédito. [Verificação do AdMob](https://developers.google.com/admob/android/ssv)

## Testes

```sh
npm run lint
npm run build
npm test -- --runInBand
```

Os testes HTTP usam PostgreSQL real e simulam as respostas dos provedores de identidade. Aponte `TEST_DATABASE_URL` para um banco de testes dedicado.

```sh
DATABASE_URL="$TEST_DATABASE_URL" npm run prisma:deploy
npm run test:e2e -- --runInBand
```

## Progresso e amizades

O cliente Android usa `https://api.mylittlepier.com`. As rotas privadas `/pier` exigem o JWT da conta. O ranking é público. O servidor obtém o dono do progresso pelo token. A chave composta de provedor e identidade externa garante uma conta por jogador. A primeira leitura cria o save. Na versão 1.9, o jogador recebe 12 iscas diárias. O instantâneo privado guarda a economia da pescaria, o álbum, o cesto, os equipamentos, os postos, as missões e o barco. Os saldos comerciais de moedas e gemas do servidor continuam protegidos nas rotas de compras e recompensas.

| Rota | Operação |
| --- | --- |
| `GET /pier/state` | Devolve o save, a revisão, o equipamento e o perfil. Na 1.9, inclui as iscas do dia UTC. |
| `GET /pier/school` | Cardume persistente da conta, período do servidor e tentativa ativa. |
| `POST /pier/cast` | Recebe `key`, `station` e o `fishId` opcional. Reserva o peixe. A cobrança de isca se aplica à 1.9. |
| `POST /pier/finish` | Recebe `attempt`, `key` e `outcome`. O encerramento usa as medidas da reserva. A captura exige ao menos 3,2 segundos desde a reserva do peixe. A tentativa expira em três minutos. |
| `POST /pier/notice` | A versão 2.2 envia `attempt`, `fishId` e `fishAt` quando um peixe se aproxima de uma boia inicialmente vazia. A tentativa pode reservar um único exemplar. |
| `POST /pier/action` | Aplica a venda, melhoria, visita ou encomenda sobre a revisão do servidor. |
| `POST /pier/wardrobe` | Recebe `item` e `action` (buy, equip, remove). Macacão (overalls), camiseta (shirt) e chapéu (hat) custam 5, 3 e 4 gemas. A resposta traz as peças compradas, a combinação vestida e o saldo. Uma repetição da compra devolve o estado atual. |
| `POST /pier/state` | Responde 426. A conta mantém o último snapshot aceito antes da atualização. |
| `GET /pier/stats`, `GET /pier/history?before=N` | Dias distintos de atividade em UTC, total de capturas, espécies, fotos distintas do álbum e recorde de comprimento, ou até 50 capturas da conta por página. Cada captura tem a revisão da gravação como chave e conserva a data da pescaria mesmo se o envio atrasar. |
| `GET /pier/players?q=Ana` | Busca por prefixo de 2 a 32 caracteres, até 30 resultados com ID, nome e avatar. |
| `GET /pier/friends` | Amizades e pedidos de entrada e saída da própria conta. |
| `POST /pier/friends/:id` | Recebe `action` com `send`, `accept` ou `decline`. Só o destinatário pode decidir sobre um pedido. |
| `GET /jobs/bait` | A Vercel envia `Authorization: Bearer` com o valor de `CRON_SECRET`. |

A migração `20261126010000_pier` cria índices para a data das iscas, o prefixo do nome, os dois lados da amizade e o histórico por jogador e revisão. A chave única do par torna a amizade simétrica e impede duplicatas. As relações com o jogador e a restrição que exige dois participantes diferentes também valem no banco.

No painel do projeto Vercel, configure `CRON_SECRET` como Sensitive em Production. O agendamento em `vercel.json` usa `0 0 * * *` (UTC). O cron repõe o saldo das contas na economia 1.9 com data anterior. A primeira leitura ou gravação após a virada aplica a mesma regra se o cron atrasar. A função diária e o PostgreSQL consomem recursos do plano contratado. Nenhum dado de save legado é importado pela migração.

### Pesca, loja e recompensas na versão 2.0

O cliente envia `X-Pier-Version: 2` ao consultar o progresso, pescar, equipar itens e pedir recompensas. A migração do save acontece na primeira chamada de progresso com esse cabeçalho. O servidor converte cada grupo de até três iscas extras restantes em uma gema, uma única vez. As iscas diárias expiram na migração e todos os arremessos passam a ser gratuitos. Se o jogador abrir uma conta já migrada com a versão 1.9, as rotas de progresso devolvem HTTP 426.

A loja recebe os IDs das roupas (R01–R04), chapéus (H01–H04), calçados (C01–C05), visuais de vara (V01–V03) e iscas permanentes. A isca comum é gratuita. Com `lure-size`, o próximo exemplar gerado usa o maior de dois sorteios de tamanho. Com `lure-rare`, a chance de cor rara em cada novo exemplar passa de 1/128 para 1/64. A compra e o equipamento usam `POST /pier/wardrobe` para a conta ou `POST /rewards/guest/wardrobe` para a instalação. A resposta inclui `gems`, `owned`, `outfit`, `hat`, `shoes`, `rodSkin` e `lure`.

Na v2.3.0, o aplicativo usa `X-Pier-Invites: time` com `X-Pier-Version: 2` em `GET /pier/bait/offer`, `GET /rewards/guest/offer/:session/0` e na reserva correspondente. O cliente conta o tempo ativo e só convida depois de uma venda. O atalho manual continua disponível. O servidor emite identificadores diários diferentes dos múltiplos de cinco, reaproveita o ticket pendente e mantém a mesma cota de quatro recompensas por dia UTC. Só o retorno validado pelo AdMob credita as duas gemas. A mudança dispensa migração.

Nas versões anteriores, ao terminar cinco jogadas, o jogador pode assistir a um vídeo por duas gemas. Capturas, fugas e arremessos vazios contam. O servidor libera até quatro convites automáticos por dia UTC. O jogador pode dispensar o convite e reabrir a oferta pelo ícone. A conta consulta `GET /pier/bait/offer`. O convidado registra cada jogada em `POST /rewards/guest/play` com `key` e `session` (UUIDs) e consulta `GET /rewards/guest/availability`. A resposta informa `plays`, `milestone` e `slots`. Um `milestone` positivo indica oferta disponível.

A reserva usa `POST /pier/bait/ad` ou `POST /rewards/guest/ad` com o marco disponível e a chave do pedido. O convidado também envia a sessão. Uma nova tentativa devolve o mesmo `ticket` pendente. O limite é de quatro reservas por jogador ou instalação a cada dia UTC. O crédito depende do callback assinado do AdMob para o bloco `2697891384`. Para a conta, use `custom_data=ticket` e `user_id=playerId`. Para o convidado, use `custom_data=guest.<ticket>` e `user_id=ticket`. A consulta de recibo com o ticket devolve `closed`, `granted` e `gemsGranted`. Se o vídeo atravessar meia-noite ou o callback chegar atrasado, o limite de quatro créditos usa a data UTC da exibição assinada pelo AdMob. A carteira do convidado sobrevive ao encerramento da sessão com a mesma credencial de instalação.

A partir da versão 2.2, `station` continua identificando o posto do pescador. O cardume pode vir de outro posto desbloqueado da mesma ilha. No arremesso, `aim` e `fishAt` são pares de coordenadas horizontais em metros, relativos ao pescador. O servidor verifica o alcance da vara, o raio de atração da boia, a capacidade do cesto e o habitat e horário do peixe. Arremessos de clientes 1.9–2.1 continuam funcionando sem coordenadas no próprio posto.

O barco conquistado na terceira encomenda da ilha inicial habilita `sail1` e `sail0` em `POST /pier/action`. A Ilha das Lanternas usa os postos 3–5, as espécies 6–10 e o snapshot v12. `lanternStory` entrega pescado para uma das quatro encomendas da história. A quarta exige um exemplar raro e concede a Bússola das Brumas. `lanternDaily` inicia a encomenda do dia e `lanternDeliver` registra uma entrega parcial ou completa. A espécie do dia alterna entre os peixes dos postos liberados quando a encomenda foi aberta. Uma entrega em andamento continua válida após a virada do dia. O cardume em `GET /pier/school` já leva em conta o posto liberado, o período do dia e o clima.

Qualquer jogador pode consultar `GET /pier/rankings`. A resposta lista até vinte contas por categoria, com posição, nome, pontuação e data. O campo opcional `avatar` contém a URL HTTPS do retrato público do Play Games, ou `null` quando não há foto. Os critérios são o total de peixes, as fotos distintas do álbum e o maior comprimento em centímetros. Em caso de empate, quem atingiu a marca antes fica à frente.

### Caixa de iscas da versão 1.9

A API devolve a oferta na gravação de cada quinta captura. O jogo usa o bloco premiado Android `2697891384`. O cliente autenticado reserva uma exibição em `POST /pier/bait/ad` com um UUID e a contagem de capturas. O banco limita a três reservas por conta e dia UTC, inclusive entre aparelhos. Fechar a oferta antes de assistir preserva a vaga. O AdMob devolve o UUID em `custom_data` e o jogador em `user_id` para `GET /rewards/admob/ssv`. A assinatura, a unidade, o titular e a transação confirmam o crédito de cinco iscas. O cliente consulta o recibo em `POST /pier/bait/status` ou `POST /rewards/guest/status` após uma reconexão. A callback de teste do console pode usar um usuário vazio.

`POST /pier/bait/purchase` usa o JWT e uma chave UUID de idempotência. Uma gema compra três iscas. As iscas extras sobrevivem à reposição diária e o jogo gasta as do dia primeiro. A migração Prisma cria a tabela de operações e os índices de limite e deduplicação.

Para o convidado, `/rewards/guest/availability`, `/rewards/guest/ad` e `/rewards/guest/status` usam uma credencial aleatória da instalação. O app Android guarda a credencial na área privada excluída do backup. O banco guarda o hash. O limite UTC sobrevive à troca de sessão. A confirmação do vídeo só acrescenta iscas à partida em memória que solicitou o anúncio.

### Monitoramento da reposição

Na Vercel, Runtime Logs registra o evento `bait.refill` com data UTC, duração, resultado e quantidade de contas alteradas. O PostgreSQL guarda cada execução bem-sucedida em `pier_refills`. A rota pública `/health/bait` responde 503 quando falta a execução esperada, com tolerância até 02h UTC.

Os eventos `pier.cast.opened`, `pier.cast.replay`, `pier.finish`, `pier.finish.replay` e `pier.finish.duplicate_rejected` usam o mesmo ID de tentativa. A tabela `pier_attempts` conserva o débito, o exemplar, o horário e o desfecho, inclusive expirações.
