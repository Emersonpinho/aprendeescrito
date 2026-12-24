# AprendeEscrito

Site de alfabetização digital com foco em celulares, feito em HTML, CSS e JavaScript. O aluno ouve uma palavra, escreve a resposta e recebe retorno; o Supabase guarda as contas e o progresso quando configurado.

## Pastas e arquivos

```text
aprendeescrito/
├── index.html                 Página principal
├── README.md                  Este guia
├── assets/
│   ├── css/site.css           Estilos e adaptação para celular
│   └── audio/correct.mp3      Som ao acertar uma resposta
│   └── js/
│       ├── main.js            Navegação e inicialização
│       ├── config.js          Cliente Supabase e funções comuns
│       ├── account.js         Login, cadastro e perfil
│       ├── learning.js        Exercícios e progresso
│       ├── audio.js           Áudio enviado e voz do navegador
│       ├── admin.js           Palavras, áudios e painel de alunos
│       └── words.js           Catálogo local para prática sem conexão
├── data/words.json            Lista inicial de 519 palavras
└── supabase/schema.sql        Tabelas, políticas RLS e carga inicial
```

## Configuração do Supabase

1. Crie um projeto Supabase.
2. Execute `supabase/schema.sql` no SQL Editor.
3. Habilite cadastro por e-mail e senha em Authentication.
4. Em `assets/js/config.js`, substitua `SUPABASE_URL` e `SUPABASE_ANON_KEY` pelos valores públicos em Project Settings → API. Não use a chave `service_role` no navegador.
5. Publique a pasta em uma hospedagem estática com HTTPS. A aplicação usa módulos JavaScript, então abra pelo servidor local ou pela hospedagem, não diretamente como `file://`.
6. Cadastre sua conta no site. Em Authentication → Users, copie seu UUID e execute `update public.profiles set role='admin' where id='UUID_DA_CONTA';` no SQL Editor.

### Confirmação de e-mail

Em **Authentication → URL Configuration** no Supabase:

- Defina **Site URL** como a URL real da aplicação (por exemplo, `http://localhost:5500/` durante o desenvolvimento ou `https://seu-dominio.com/` em produção).
- Adicione essa mesma URL em **Redirect URLs**.
- Para testar localmente, adicione também `http://localhost:5500/**` e, se a porta for outra, substitua-a pelas URLs que seu servidor usa.
- Ao usar o navegador de confirmação em modo privado ou em outro dispositivo, abra o site novamente e use a senha cadastrada caso a conta ainda não apareça.

## Recursos

- Em respostas incorretas, a comparação marca letras certas, letras em outra posição, letras ausentes e espaços faltando. A palavra só é revelada quando o aluno pede.
- Na resposta escrita, letras maiúsculas/minúsculas e acentos são ignorados. Por exemplo, “avó” e “avo” são considerados corretos.
- Sem credenciais, é possível praticar com 447 palavras significativas e com a melhor voz pt-BR disponível no aparelho; o progresso local fica no dispositivo. O seletor “Voz da leitura” permite trocar entre as vozes instaladas no navegador.
- Com Supabase configurado, o aluno pode se cadastrar, entrar e sincronizar tentativas e palavras aprendidas.
- Administradores podem criar, editar e excluir palavras, mudar níveis, enviar e ouvir arquivos de áudio e ver os totais dos alunos.
- O som curto `assets/audio/correct.mp3` toca ao acertar; uma animação leve de confetes acompanha a mensagem positiva.
- Os arquivos de áudio ficam no bucket `word-audio`. Áudios enviados pelo administrador têm prioridade sobre a voz do navegador. A leitura é pública para reprodução; gravação e exclusão exigem função admin via RLS.
