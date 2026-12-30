# Sistema da escuna — versão offline

É o mesmo "Sistema da escuna" que você usa no Claude, com as mesmas telas, preparado para:

- **funcionar no barco sem internet nenhuma**. Os celulares entram no Wi‑Fi do barco, e tudo o que um lança aparece na hora nos outros (caixa, bar, cozinha);
- **mandar tudo para a nuvem quando a Starlink tiver sinal**. O backup completo sai de 30 em 30 minutos, e as mudanças sobem em poucos segundos;
- **receber no barco os vouchers lançados em terra**: você lança de casa, e eles descem para o barco assim que houver sinal.

```
NO BARCO (funciona sem internet)            EM TERRA
┌─────────────────────────────┐            ┌─────────────────────────┐
│ Notebook (este sistema)     │  Starlink  │ Nuvem (Supabase)        │
│  - banco de dados local     │◄──────────►│  - cópia de tudo        │
│  - backup a cada 30 min     │ quando há  │  - backups              │
│ Celulares no Wi‑Fi do barco │   sinal    │ Site para usar de casa  │
└─────────────────────────────┘            └─────────────────────────┘
```

Se faltar sinal, nada se perde. As mudanças ficam guardadas e sobem sozinhas quando a conexão voltar. Se o barco e a terra mexerem na mesma comanda ao mesmo tempo, cada campo fica com a mudança mais recente, sem que uma apague a outra.

---

## 1. Instalar no notebook do barco (uma vez só)

1. Instale o **Node.js**: entre em https://nodejs.org, clique no botão **LTS** e instale com "Avançar" em tudo.
2. Baixe este projeto do GitHub (botão verde **Code → Download ZIP**) e descompacte numa pasta fixa, por exemplo `C:\Escuna`.
3. Abra a pasta do projeto e dê dois cliques em **`iniciar.bat`**.
   - Se o Windows perguntar sobre o firewall, marque **Redes privadas** e clique em **Permitir**.
   - A janela mostra o endereço para os celulares (ex.: `http://192.168.1.20:3000`) e o **PIN do administrador**. Anote os dois.
4. Para o sistema ligar sozinho com o notebook, dê dois cliques em **`ligar-junto-com-o-windows.bat`**.
5. **Não deixe o notebook dormir**: Configurações do Windows → Sistema → Energia → "Quando conectado, suspender após" → **Nunca**.

> **Não feche a janela preta** enquanto o barco estiver operando. Se ela fechar sem querer, o `iniciar.bat` liga o sistema de novo sozinho.

### Atualização automática

Depois de instalado, o notebook se atualiza sozinho. Com internet, ele confere o GitHub a cada 30 minutos, baixa a versão nova e só troca depois de **30 minutos sem nenhum lançamento**. A troca leva alguns segundos.

- Os dados (`dados`) e o `config.json` nunca são tocados.
- Se a versão nova não ligar, ele volta sozinho para a anterior.
- Para desativar, coloque `"atualizar": false` no `config.json`.

## 2. Contas: cada pessoa com o seu e‑mail e a sua senha

Ninguém usa conta dos outros. Cada pessoa tem e‑mail e senha próprios, e o sistema registra quem fez cada coisa (na Auditoria).

**Você (dono), na primeira vez:**
1. No notebook, abra `http://localhost:3000` e toque em **Criar conta**.
2. Preencha nome, e‑mail e senha (mínimo 8 caracteres).
3. No campo **PIN do administrador**, digite o PIN que apareceu na janela preta (também está no `config.json`). É isso que faz a sua conta ser a do **dono**. O PIN só serve para isso.

**Cada funcionário:**
1. Conecta o celular no **Wi‑Fi do barco** e abre o endereço que aparece na janela preta, por exemplo `http://192.168.1.20:3000`.
2. Toca em **Criar conta** e preenche nome, e‑mail e senha (sem PIN).
3. Você libera a função dele em **Configurações → Acessos** (caixa, bar, cozinha…). Até lá ele não vê nenhum dado.
4. Depois disso, é só **Entrar** com e‑mail e senha. A mesma conta funciona em qualquer celular.

**Segurança embutida:**
- as senhas ficam guardadas só como código embaralhado (scrypt), nunca em texto;
- 5 senhas erradas seguidas bloqueiam a tentativa por 15 minutos;
- cada pessoa pode trocar a própria senha no menu da bolinha de situação (canto da tela) → **Trocar minha senha**;
- **esqueceu a senha?** Feche o sistema e rode `node ferramentas/redefinir-senha.js email@da.pessoa.com NovaSenha123`.

> Use um Wi‑Fi **só da equipe**, com senha, separado do Wi‑Fi dos passageiros.

**Acesso ao site (de casa):** entre no site como dono e vá em **Configurações → Acessos → Criar acesso para outra pessoa**. É para gente de confiança: administrador e gerente veem o dinheiro dos dois barcos. Esse acesso vale para o site; no notebook, a pessoa cria a conta dela separadamente.

## 3. Trazer os dados que já estão no Claude

1. No sistema aberto **no Claude** (entrando como dono), vá em **Configurações → Segurança → Cópia de segurança** e use **Baixar cópia dos dados**. Vem um arquivo `backup-escunas-AAAA-MM-DD.json`.
2. Copie esse arquivo para o notebook.
3. **Feche** a janela do sistema.
4. Abra o "Prompt de Comando" na pasta do projeto e rode:
   ```
   node ferramentas/importar-dados.js C:\caminho\backup-escunas-AAAA-MM-DD.json
   ```
5. Ligue de novo com `iniciar.bat`.
6. **Cadastre as senhas de novo** em Configurações → Segurança. Por segurança, a cópia do Claude não traz as senhas, e o sistema volta para as senhas padrão até você trocar.

Fotos de comprovantes e vouchers antigos ficam no Claude. A cópia traz só os dados.

## 4. Ligar a nuvem (backup em casa e vouchers de terra)

Use o projeto do Supabase que você já tem.

1. Entre em https://supabase.com → seu projeto → **SQL Editor** → **New query**.
2. Cole todo o conteúdo do arquivo **`supabase.sql`** (desta pasta) e clique em **Run**.
3. Vá em **Authentication → Users → Add user → Create new user** e crie dois usuários:
   - `barco@...`, o usuário do notebook, com uma senha forte;
   - o seu e‑mail, para usar em casa.
4. Volte ao **SQL Editor** e rode, trocando pelos seus e‑mails:
   ```sql
   select escuna_liberar('barco@...', 'Notebook do barco', false, true);
   select escuna_liberar('seu@email.com', 'Seu nome', true);
   ```
   O último `true` do notebook deixa ele sincronizar o barco inteiro. Use só para ele.
   Depois, em **Authentication → Sign In / Providers**, desligue **Allow new users to sign up**: os acessos passam a ser criados só pelo sistema.
5. No notebook, feche o sistema, abra o arquivo **`config.json`** (no Bloco de Notas) e preencha:
   ```json
   "nuvem": {
     "url": "https://SEU-PROJETO.supabase.co",
     "chavePublica": "sb_publishable_...",
     "email": "barco@...",
     "senha": "a senha forte do usuário do barco"
   }
   ```
   A URL e a chave pública ficam no Supabase, em **Project Settings → API**. **Nunca** use a chave `service_role` / `secret`.
6. Ligue o sistema. Em `http://localhost:3000/status.html` você vê se a nuvem conectou, quantas mudanças faltam subir e quando saiu o último backup.

### Usar de casa / lançar voucher em terra

O sistema também abre em terra, falando direto com a nuvem, pelo **GitHub Pages**. Depois de publicado, o endereço é:

`https://luismiguelcardosob-stack.github.io/sistema-escuna/`

Entre com o **seu e‑mail e senha** do Supabase. O que você lançar ali (um voucher, por exemplo) desce para o barco assim que a Starlink tiver sinal.

Para publicar (uma vez só), no GitHub, dentro do repositório:
1. **Settings → General → Danger Zone → Change visibility → Make public.** O repositório só tem código: seus dados ficam no Supabase, e as senhas e o `config.json` nunca vão para o GitHub.
2. **Settings → Pages → Build and deployment → Source: Deploy from a branch**, escolha a branch **main**, a pasta **/docs**, e clique em **Save**.
3. Espere 1 a 2 minutos e abra o endereço acima.

### Onde ficam os backups

- **No notebook**: pasta `dados/backups`. Ficam todos os dos últimos 3 dias e um por dia nos últimos 90 dias.
- **Na nuvem**: Supabase → **Storage → escuna → backups**.
- Para restaurar um backup: feche o sistema e rode `node ferramentas/importar-dados.js dados/backups/ARQUIVO.json`.

## 5. Atualizar o sistema quando ele mudar no Claude

1. Baixe o HTML novo do artefato.
2. Rode `node ferramentas/importar-artefato.js artefato.html`. O `docs/index.html` é refeito.
3. Envie para o GitHub e copie a pasta para o notebook. **Não apague** a pasta `dados` nem o `config.json`.

## O que funciona diferente do Claude

| No Claude | Aqui |
|---|---|
| Login pela conta do Claude | No barco: e‑mail e senha de cada pessoa + liberação do dono. Em terra: e‑mail e senha do Supabase |
| Leitura automática de voucher por foto (IA) | Não existe offline. O sistema pede para digitar os dados do voucher (a foto continua sendo guardada) |
| Precisa de internet | Funciona sem internet no barco |

## Problemas comuns

- **Celular não abre o endereço**: ele está no mesmo Wi‑Fi do notebook? O notebook está ligado com a janela preta aberta? Se o endereço mudou (o roteador trocou o IP), olhe o novo na janela preta.
- **Faixa vermelha "Sem notebook" no celular**: o celular perdeu o Wi‑Fi. Pode continuar lançando: fica guardado no aparelho e sobe sozinho quando voltar.
- **status.html mostra "Sem internet"**: a Starlink está sem sinal ou desligada. O barco funciona normal, e tudo sobe quando o sinal voltar.
- **Esqueci o PIN do administrador**: abra o `config.json` no Bloco de Notas e veja (ou troque) o `pinAdmin`.
- **Esqueci a minha senha**: veja "Contas" acima (`redefinir-senha.js`).
- **Rodar os testes automáticos** (para quem for mexer no código): `node --test`.
