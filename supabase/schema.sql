-- Execute uma vez no SQL Editor do Supabase.
create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Aluno',
  email text,
  role text not null default 'student' check (role in ('student', 'admin')),
  created_at timestamptz not null default now()
);

alter table public.profiles add column if not exists email text;

create table if not exists public.words (
  id uuid primary key default gen_random_uuid(),
  text text not null unique,
  level int not null check (level between 1 and 5),
  hint text not null default '',
  audio_url text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.progress (
  user_id uuid not null references public.profiles(id) on delete cascade,
  word_id uuid not null references public.words(id) on delete cascade,
  attempts int not null default 0,
  correct_count int not null default 0,
  last_seen timestamptz not null default now(),
  primary key (user_id, word_id)
);

create table if not exists public.activity_logs (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  word_id uuid not null references public.words(id) on delete cascade,
  is_correct boolean not null,
  answer text not null default '',
  created_at timestamptz not null default now()
);

create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

create or replace function public.on_signup()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (id, display_name, email)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)),
    new.email
  )
  on conflict (id) do update set
    email = excluded.email;
  return new;
end;
$$;

update public.profiles p
set email = u.email
from auth.users u
where u.id = p.id and (p.email is null or p.email = '');

create or replace function public.get_admin_students()
returns table (
  id uuid,
  display_name text,
  email text,
  role text,
  created_at timestamptz,
  words_practiced bigint,
  words_learned bigint,
  total_attempts bigint,
  total_correct bigint,
  last_activity timestamptz
)
language sql stable security definer set search_path = public
as $$
  select
    p.id,
    p.display_name,
    coalesce(nullif(p.email, ''), u.email) as email,
    p.role,
    p.created_at,
    count(pr.word_id) as words_practiced,
    count(pr.word_id) filter (where pr.correct_count > 0) as words_learned,
    coalesce(sum(pr.attempts), 0) as total_attempts,
    coalesce(sum(pr.correct_count), 0) as total_correct,
    max(pr.last_seen) as last_activity
  from public.profiles p
  left join auth.users u on u.id = p.id
  left join public.progress pr on pr.user_id = p.id
  where public.is_admin() and p.role = 'student'
  group by p.id, p.display_name, p.email, u.email, p.role, p.created_at
  order by words_learned desc, last_activity desc nulls last, p.display_name asc;
$$;

drop trigger if exists create_profile_after_signup on auth.users;
create trigger create_profile_after_signup
after insert on auth.users
for each row execute function public.on_signup();

create or replace function public.record_attempt(
  p_word_id uuid,
  p_answer text,
  p_is_correct boolean
)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Login necessário';
  end if;

  insert into public.progress (
    user_id, word_id, attempts, correct_count, last_seen
  ) values (
    auth.uid(), p_word_id, 1, case when p_is_correct then 1 else 0 end, now()
  )
  on conflict (user_id, word_id) do update set
    attempts = progress.attempts + 1,
    correct_count = progress.correct_count + excluded.correct_count,
    last_seen = now();

  insert into public.activity_logs (user_id, word_id, is_correct, answer)
  values (auth.uid(), p_word_id, p_is_correct, coalesce(p_answer, ''));
end;
$$;

grant usage on schema public to anon, authenticated;

grant select on table public.words to anon, authenticated;
grant insert, update, delete on table public.words to authenticated;

grant select, insert, update on table public.profiles to authenticated;
grant select, insert, update on table public.progress to authenticated;
grant select, insert on table public.activity_logs to authenticated;

grant execute on function public.is_admin() to anon, authenticated;
grant execute on function public.get_admin_students() to authenticated;
grant execute on function public.record_attempt(uuid, text, boolean)
to authenticated;

alter table public.profiles enable row level security;
alter table public.words enable row level security;
alter table public.progress enable row level security;
alter table public.activity_logs enable row level security;

create policy "profiles read" on public.profiles
for select to authenticated
using (id = auth.uid() or public.is_admin());

create policy "profiles insert own" on public.profiles
for insert to authenticated
with check (id = auth.uid() and role = 'student');

create policy "profiles update" on public.profiles
for update to authenticated
using (id = auth.uid() or public.is_admin())
with check ((id = auth.uid() and role = 'student') or public.is_admin());

create policy "words visible" on public.words
for select to anon, authenticated
using (active or public.is_admin());

create policy "admin manages words" on public.words
for all to authenticated
using (public.is_admin()) with check (public.is_admin());

create policy "progress read" on public.progress
for select to authenticated
using (user_id = auth.uid() or public.is_admin());

create policy "progress insert" on public.progress
for insert to authenticated
with check (user_id = auth.uid());

create policy "progress update" on public.progress
for update to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "logs read" on public.activity_logs
for select to authenticated
using (user_id = auth.uid() or public.is_admin());

create policy "logs insert" on public.activity_logs
for insert to authenticated
with check (user_id = auth.uid());

insert into storage.buckets (id, name, public)
values ('word-audio', 'word-audio', true)
on conflict (id) do nothing;

create policy "audio public read" on storage.objects
for select to anon, authenticated
using (bucket_id = 'word-audio');

create policy "admin audio upload" on storage.objects
for insert to authenticated
with check (bucket_id = 'word-audio' and public.is_admin());

create policy "admin audio update" on storage.objects
for update to authenticated
using (bucket_id = 'word-audio' and public.is_admin())
with check (bucket_id = 'word-audio' and public.is_admin());

create policy "admin audio delete" on storage.objects
for delete to authenticated
using (bucket_id = 'word-audio' and public.is_admin());

insert into public.words (text, level, hint) values
('casa', 1, 'A palavra “casa” tem 4 letras. Leia devagar e observe cada parte.'),
('bola', 1, 'A palavra “bola” tem 4 letras. Leia devagar e observe cada parte.'),
('gato', 1, 'A palavra “gato” tem 4 letras. Leia devagar e observe cada parte.'),
('cachorro', 1, 'A palavra “cachorro” tem 8 letras. Leia devagar e observe cada parte.'),
('mesa', 1, 'A palavra “mesa” tem 4 letras. Leia devagar e observe cada parte.'),
('cadeira', 1, 'A palavra “cadeira” tem 7 letras. Leia devagar e observe cada parte.'),
('cama', 1, 'A palavra “cama” tem 4 letras. Leia devagar e observe cada parte.'),
('porta', 1, 'A palavra “porta” tem 5 letras. Leia devagar e observe cada parte.'),
('rua', 1, 'A palavra “rua” tem 3 letras. Leia devagar e observe cada parte.'),
('escola', 1, 'A palavra “escola” tem 6 letras. Leia devagar e observe cada parte.'),
('carro', 1, 'A palavra “carro” tem 5 letras. Leia devagar e observe cada parte.'),
('barco', 1, 'A palavra “barco” tem 5 letras. Leia devagar e observe cada parte.'),
('flor', 1, 'A palavra “flor” tem 4 letras. Leia devagar e observe cada parte.'),
('sol', 1, 'A palavra “sol” tem 3 letras. Leia devagar e observe cada parte.'),
('lua', 1, 'A palavra “lua” tem 3 letras. Leia devagar e observe cada parte.'),
('chuva', 1, 'A palavra “chuva” tem 5 letras. Leia devagar e observe cada parte.'),
('vento', 1, 'A palavra “vento” tem 5 letras. Leia devagar e observe cada parte.'),
('fogo', 1, 'A palavra “fogo” tem 4 letras. Leia devagar e observe cada parte.'),
('água', 1, 'A palavra “água” tem 4 letras. Leia devagar e observe cada parte.'),
('pão', 1, 'A palavra “pão” tem 3 letras. Leia devagar e observe cada parte.'),
('leite', 1, 'A palavra “leite” tem 5 letras. Leia devagar e observe cada parte.'),
('café', 1, 'A palavra “café” tem 4 letras. Leia devagar e observe cada parte.'),
('arroz', 1, 'A palavra “arroz” tem 5 letras. Leia devagar e observe cada parte.'),
('feijão', 1, 'A palavra “feijão” tem 6 letras. Leia devagar e observe cada parte.'),
('carne', 1, 'A palavra “carne” tem 5 letras. Leia devagar e observe cada parte.'),
('peixe', 1, 'A palavra “peixe” tem 5 letras. Leia devagar e observe cada parte.'),
('frango', 1, 'A palavra “frango” tem 6 letras. Leia devagar e observe cada parte.'),
('ovo', 1, 'A palavra “ovo” tem 3 letras. Leia devagar e observe cada parte.'),
('queijo', 1, 'A palavra “queijo” tem 6 letras. Leia devagar e observe cada parte.'),
('maçã', 1, 'A palavra “maçã” tem 4 letras. Leia devagar e observe cada parte.'),
('banana', 1, 'A palavra “banana” tem 6 letras. Leia devagar e observe cada parte.'),
('laranja', 1, 'A palavra “laranja” tem 7 letras. Leia devagar e observe cada parte.'),
('uva', 1, 'A palavra “uva” tem 3 letras. Leia devagar e observe cada parte.'),
('limão', 1, 'A palavra “limão” tem 5 letras. Leia devagar e observe cada parte.'),
('manga', 1, 'A palavra “manga” tem 5 letras. Leia devagar e observe cada parte.'),
('tomate', 1, 'A palavra “tomate” tem 6 letras. Leia devagar e observe cada parte.'),
('batata', 1, 'A palavra “batata” tem 6 letras. Leia devagar e observe cada parte.'),
('cebola', 1, 'A palavra “cebola” tem 6 letras. Leia devagar e observe cada parte.'),
('alho', 1, 'A palavra “alho” tem 4 letras. Leia devagar e observe cada parte.'),
('sal', 1, 'A palavra “sal” tem 3 letras. Leia devagar e observe cada parte.'),
('bolo', 1, 'A palavra “bolo” tem 4 letras. Leia devagar e observe cada parte.'),
('praça', 1, 'A palavra “praça” tem 5 letras. Leia devagar e observe cada parte.'),
('parque', 1, 'A palavra “parque” tem 6 letras. Leia devagar e observe cada parte.'),
('loja', 1, 'A palavra “loja” tem 4 letras. Leia devagar e observe cada parte.'),
('banco', 1, 'A palavra “banco” tem 5 letras. Leia devagar e observe cada parte.'),
('ônibus', 1, 'A palavra “ônibus” tem 6 letras. Leia devagar e observe cada parte.'),
('cidade', 1, 'A palavra “cidade” tem 6 letras. Leia devagar e observe cada parte.'),
('praia', 1, 'A palavra “praia” tem 5 letras. Leia devagar e observe cada parte.'),
('rio', 1, 'A palavra “rio” tem 3 letras. Leia devagar e observe cada parte.'),
('mar', 1, 'A palavra “mar” tem 3 letras. Leia devagar e observe cada parte.'),
('árvore', 1, 'A palavra “árvore” tem 6 letras. Leia devagar e observe cada parte.'),
('jardim', 1, 'A palavra “jardim” tem 6 letras. Leia devagar e observe cada parte.'),
('pedra', 1, 'A palavra “pedra” tem 5 letras. Leia devagar e observe cada parte.'),
('areia', 1, 'A palavra “areia” tem 5 letras. Leia devagar e observe cada parte.'),
('grama', 1, 'A palavra “grama” tem 5 letras. Leia devagar e observe cada parte.'),
('galinha', 1, 'A palavra “galinha” tem 7 letras. Leia devagar e observe cada parte.'),
('cavalo', 1, 'A palavra “cavalo” tem 6 letras. Leia devagar e observe cada parte.'),
('vaca', 1, 'A palavra “vaca” tem 4 letras. Leia devagar e observe cada parte.'),
('coelho', 1, 'A palavra “coelho” tem 6 letras. Leia devagar e observe cada parte.'),
('mão', 1, 'A palavra “mão” tem 3 letras. Leia devagar e observe cada parte.'),
('pé', 1, 'A palavra “pé” tem 2 letras. Leia devagar e observe cada parte.'),
('olho', 1, 'A palavra “olho” tem 4 letras. Leia devagar e observe cada parte.'),
('nariz', 1, 'A palavra “nariz” tem 5 letras. Leia devagar e observe cada parte.'),
('boca', 1, 'A palavra “boca” tem 4 letras. Leia devagar e observe cada parte.'),
('cabelo', 1, 'A palavra “cabelo” tem 6 letras. Leia devagar e observe cada parte.'),
('braço', 1, 'A palavra “braço” tem 5 letras. Leia devagar e observe cada parte.'),
('perna', 1, 'A palavra “perna” tem 5 letras. Leia devagar e observe cada parte.'),
('livro', 1, 'A palavra “livro” tem 5 letras. Leia devagar e observe cada parte.'),
('lápis', 1, 'A palavra “lápis” tem 5 letras. Leia devagar e observe cada parte.'),
('papel', 1, 'A palavra “papel” tem 5 letras. Leia devagar e observe cada parte.'),
('nome', 1, 'A palavra “nome” tem 4 letras. Leia devagar e observe cada parte.'),
('família', 1, 'A palavra “família” tem 7 letras. Leia devagar e observe cada parte.'),
('mãe', 1, 'A palavra “mãe” tem 3 letras. Leia devagar e observe cada parte.'),
('pai', 1, 'A palavra “pai” tem 3 letras. Leia devagar e observe cada parte.'),
('filho', 1, 'A palavra “filho” tem 5 letras. Leia devagar e observe cada parte.'),
('filha', 1, 'A palavra “filha” tem 5 letras. Leia devagar e observe cada parte.'),
('irmão', 1, 'A palavra “irmão” tem 5 letras. Leia devagar e observe cada parte.'),
('irmã', 1, 'A palavra “irmã” tem 4 letras. Leia devagar e observe cada parte.'),
('avó', 1, 'A palavra “avó” tem 3 letras. Leia devagar e observe cada parte.'),
('avô', 1, 'A palavra “avô” tem 3 letras. Leia devagar e observe cada parte.'),
('amigo', 1, 'A palavra “amigo” tem 5 letras. Leia devagar e observe cada parte.'),
('amiga', 1, 'A palavra “amiga” tem 5 letras. Leia devagar e observe cada parte.'),
('roupa', 1, 'A palavra “roupa” tem 5 letras. Leia devagar e observe cada parte.'),
('sapato', 1, 'A palavra “sapato” tem 6 letras. Leia devagar e observe cada parte.'),
('bolsa', 1, 'A palavra “bolsa” tem 5 letras. Leia devagar e observe cada parte.'),
('telefone', 1, 'A palavra “telefone” tem 8 letras. Leia devagar e observe cada parte.'),
('foto', 1, 'A palavra “foto” tem 4 letras. Leia devagar e observe cada parte.'),
('tela', 1, 'A palavra “tela” tem 4 letras. Leia devagar e observe cada parte.'),
('chave', 1, 'A palavra “chave” tem 5 letras. Leia devagar e observe cada parte.'),
('prato', 1, 'A palavra “prato” tem 5 letras. Leia devagar e observe cada parte.'),
('copo', 2, 'A palavra “copo” tem 4 letras. Leia devagar e observe cada parte.'),
('colher', 2, 'A palavra “colher” tem 6 letras. Leia devagar e observe cada parte.'),
('garfo', 2, 'A palavra “garfo” tem 5 letras. Leia devagar e observe cada parte.'),
('faca', 2, 'A palavra “faca” tem 4 letras. Leia devagar e observe cada parte.'),
('panela', 2, 'A palavra “panela” tem 6 letras. Leia devagar e observe cada parte.'),
('quarto', 2, 'A palavra “quarto” tem 6 letras. Leia devagar e observe cada parte.'),
('sala', 2, 'A palavra “sala” tem 4 letras. Leia devagar e observe cada parte.'),
('janela', 2, 'A palavra “janela” tem 6 letras. Leia devagar e observe cada parte.'),
('cozinha', 2, 'A palavra “cozinha” tem 7 letras. Leia devagar e observe cada parte.'),
('banheiro', 2, 'A palavra “banheiro” tem 8 letras. Leia devagar e observe cada parte.'),
('relógio', 2, 'A palavra “relógio” tem 7 letras. Leia devagar e observe cada parte.'),
('bom', 2, 'A palavra “bom” tem 3 letras. Leia devagar e observe cada parte.'),
('grande', 2, 'A palavra “grande” tem 6 letras. Leia devagar e observe cada parte.'),
('pequeno', 2, 'A palavra “pequeno” tem 7 letras. Leia devagar e observe cada parte.'),
('novo', 2, 'A palavra “novo” tem 4 letras. Leia devagar e observe cada parte.'),
('velho', 2, 'A palavra “velho” tem 5 letras. Leia devagar e observe cada parte.'),
('dia', 2, 'A palavra “dia” tem 3 letras. Leia devagar e observe cada parte.'),
('noite', 2, 'A palavra “noite” tem 5 letras. Leia devagar e observe cada parte.'),
('manhã', 2, 'A palavra “manhã” tem 5 letras. Leia devagar e observe cada parte.'),
('tarde', 2, 'A palavra “tarde” tem 5 letras. Leia devagar e observe cada parte.'),
('tempo', 2, 'A palavra “tempo” tem 5 letras. Leia devagar e observe cada parte.'),
('hora', 2, 'A palavra “hora” tem 4 letras. Leia devagar e observe cada parte.'),
('minuto', 2, 'A palavra “minuto” tem 6 letras. Leia devagar e observe cada parte.'),
('semana', 2, 'A palavra “semana” tem 6 letras. Leia devagar e observe cada parte.'),
('mês', 2, 'A palavra “mês” tem 3 letras. Leia devagar e observe cada parte.'),
('ano', 2, 'A palavra “ano” tem 3 letras. Leia devagar e observe cada parte.'),
('lar', 2, 'A palavra “lar” tem 3 letras. Leia devagar e observe cada parte.'),
('parede', 2, 'A palavra “parede” tem 6 letras. Leia devagar e observe cada parte.'),
('chão', 2, 'A palavra “chão” tem 4 letras. Leia devagar e observe cada parte.'),
('teto', 2, 'A palavra “teto” tem 4 letras. Leia devagar e observe cada parte.'),
('sofá', 2, 'A palavra “sofá” tem 4 letras. Leia devagar e observe cada parte.'),
('armário', 2, 'A palavra “armário” tem 7 letras. Leia devagar e observe cada parte.'),
('fogão', 2, 'A palavra “fogão” tem 5 letras. Leia devagar e observe cada parte.'),
('geladeira', 2, 'A palavra “geladeira” tem 9 letras. Leia devagar e observe cada parte.'),
('chá', 2, 'A palavra “chá” tem 3 letras. Leia devagar e observe cada parte.'),
('fruta', 2, 'A palavra “fruta” tem 5 letras. Leia devagar e observe cada parte.'),
('pera', 2, 'A palavra “pera” tem 4 letras. Leia devagar e observe cada parte.'),
('melancia', 2, 'A palavra “melancia” tem 8 letras. Leia devagar e observe cada parte.'),
('morango', 2, 'A palavra “morango” tem 7 letras. Leia devagar e observe cada parte.'),
('abacaxi', 2, 'A palavra “abacaxi” tem 7 letras. Leia devagar e observe cada parte.'),
('cenoura', 2, 'A palavra “cenoura” tem 7 letras. Leia devagar e observe cada parte.'),
('alface', 2, 'A palavra “alface” tem 6 letras. Leia devagar e observe cada parte.'),
('milho', 2, 'A palavra “milho” tem 5 letras. Leia devagar e observe cada parte.'),
('doce', 2, 'A palavra “doce” tem 4 letras. Leia devagar e observe cada parte.'),
('açúcar', 2, 'A palavra “açúcar” tem 6 letras. Leia devagar e observe cada parte.'),
('farinha', 2, 'A palavra “farinha” tem 7 letras. Leia devagar e observe cada parte.'),
('igreja', 2, 'A palavra “igreja” tem 6 letras. Leia devagar e observe cada parte.'),
('mercado', 2, 'A palavra “mercado” tem 7 letras. Leia devagar e observe cada parte.'),
('farmácia', 2, 'A palavra “farmácia” tem 8 letras. Leia devagar e observe cada parte.'),
('hospital', 2, 'A palavra “hospital” tem 8 letras. Leia devagar e observe cada parte.'),
('posto', 2, 'A palavra “posto” tem 5 letras. Leia devagar e observe cada parte.'),
('bicicleta', 2, 'A palavra “bicicleta” tem 9 letras. Leia devagar e observe cada parte.'),
('moto', 2, 'A palavra “moto” tem 4 letras. Leia devagar e observe cada parte.'),
('trem', 2, 'A palavra “trem” tem 4 letras. Leia devagar e observe cada parte.'),
('avião', 2, 'A palavra “avião” tem 5 letras. Leia devagar e observe cada parte.'),
('estrada', 2, 'A palavra “estrada” tem 7 letras. Leia devagar e observe cada parte.'),
('bairro', 2, 'A palavra “bairro” tem 6 letras. Leia devagar e observe cada parte.'),
('campo', 2, 'A palavra “campo” tem 5 letras. Leia devagar e observe cada parte.'),
('céu', 2, 'A palavra “céu” tem 3 letras. Leia devagar e observe cada parte.'),
('estrela', 2, 'A palavra “estrela” tem 7 letras. Leia devagar e observe cada parte.'),
('nuvem', 2, 'A palavra “nuvem” tem 5 letras. Leia devagar e observe cada parte.'),
('calor', 2, 'A palavra “calor” tem 5 letras. Leia devagar e observe cada parte.'),
('frio', 2, 'A palavra “frio” tem 4 letras. Leia devagar e observe cada parte.'),
('terra', 2, 'A palavra “terra” tem 5 letras. Leia devagar e observe cada parte.'),
('animal', 2, 'A palavra “animal” tem 6 letras. Leia devagar e observe cada parte.'),
('pássaro', 2, 'A palavra “pássaro” tem 7 letras. Leia devagar e observe cada parte.'),
('porco', 2, 'A palavra “porco” tem 5 letras. Leia devagar e observe cada parte.'),
('ovelha', 2, 'A palavra “ovelha” tem 6 letras. Leia devagar e observe cada parte.'),
('tartaruga', 2, 'A palavra “tartaruga” tem 9 letras. Leia devagar e observe cada parte.'),
('borboleta', 2, 'A palavra “borboleta” tem 9 letras. Leia devagar e observe cada parte.'),
('abelha', 2, 'A palavra “abelha” tem 6 letras. Leia devagar e observe cada parte.'),
('formiga', 2, 'A palavra “formiga” tem 7 letras. Leia devagar e observe cada parte.'),
('corpo', 2, 'A palavra “corpo” tem 5 letras. Leia devagar e observe cada parte.'),
('cabeça', 2, 'A palavra “cabeça” tem 6 letras. Leia devagar e observe cada parte.'),
('rosto', 2, 'A palavra “rosto” tem 5 letras. Leia devagar e observe cada parte.'),
('orelha', 2, 'A palavra “orelha” tem 6 letras. Leia devagar e observe cada parte.'),
('dedo', 2, 'A palavra “dedo” tem 4 letras. Leia devagar e observe cada parte.'),
('coração', 2, 'A palavra “coração” tem 7 letras. Leia devagar e observe cada parte.'),
('saúde', 2, 'A palavra “saúde” tem 5 letras. Leia devagar e observe cada parte.'),
('médico', 2, 'A palavra “médico” tem 6 letras. Leia devagar e observe cada parte.'),
('remédio', 2, 'A palavra “remédio” tem 7 letras. Leia devagar e observe cada parte.'),
('banho', 2, 'A palavra “banho” tem 5 letras. Leia devagar e observe cada parte.'),
('camisa', 2, 'A palavra “camisa” tem 6 letras. Leia devagar e observe cada parte.'),
('calça', 2, 'A palavra “calça” tem 5 letras. Leia devagar e observe cada parte.'),
('vestido', 2, 'A palavra “vestido” tem 7 letras. Leia devagar e observe cada parte.'),
('saia', 2, 'A palavra “saia” tem 4 letras. Leia devagar e observe cada parte.'),
('meia', 2, 'A palavra “meia” tem 4 letras. Leia devagar e observe cada parte.'),
('chapéu', 2, 'A palavra “chapéu” tem 6 letras. Leia devagar e observe cada parte.'),
('caderno', 2, 'A palavra “caderno” tem 7 letras. Leia devagar e observe cada parte.'),
('caneta', 2, 'A palavra “caneta” tem 6 letras. Leia devagar e observe cada parte.'),
('carta', 3, 'A palavra “carta” tem 5 letras. Leia devagar e observe cada parte.'),
('palavra', 3, 'A palavra “palavra” tem 7 letras. Leia devagar e observe cada parte.'),
('letra', 3, 'A palavra “letra” tem 5 letras. Leia devagar e observe cada parte.'),
('número', 3, 'A palavra “número” tem 6 letras. Leia devagar e observe cada parte.'),
('cor', 3, 'A palavra “cor” tem 3 letras. Leia devagar e observe cada parte.'),
('azul', 3, 'A palavra “azul” tem 4 letras. Leia devagar e observe cada parte.'),
('amarelo', 3, 'A palavra “amarelo” tem 7 letras. Leia devagar e observe cada parte.'),
('vermelho', 3, 'A palavra “vermelho” tem 8 letras. Leia devagar e observe cada parte.'),
('verde', 3, 'A palavra “verde” tem 5 letras. Leia devagar e observe cada parte.'),
('branco', 3, 'A palavra “branco” tem 6 letras. Leia devagar e observe cada parte.'),
('preto', 3, 'A palavra “preto” tem 5 letras. Leia devagar e observe cada parte.'),
('rosa', 3, 'A palavra “rosa” tem 4 letras. Leia devagar e observe cada parte.'),
('roxo', 3, 'A palavra “roxo” tem 4 letras. Leia devagar e observe cada parte.'),
('marrom', 3, 'A palavra “marrom” tem 6 letras. Leia devagar e observe cada parte.'),
('cinza', 3, 'A palavra “cinza” tem 5 letras. Leia devagar e observe cada parte.'),
('tio', 3, 'A palavra “tio” tem 3 letras. Leia devagar e observe cada parte.'),
('tia', 3, 'A palavra “tia” tem 3 letras. Leia devagar e observe cada parte.'),
('primo', 3, 'A palavra “primo” tem 5 letras. Leia devagar e observe cada parte.'),
('vizinho', 3, 'A palavra “vizinho” tem 7 letras. Leia devagar e observe cada parte.'),
('pessoa', 3, 'A palavra “pessoa” tem 6 letras. Leia devagar e observe cada parte.'),
('gente', 3, 'A palavra “gente” tem 5 letras. Leia devagar e observe cada parte.'),
('criança', 3, 'A palavra “criança” tem 7 letras. Leia devagar e observe cada parte.'),
('jovem', 3, 'A palavra “jovem” tem 5 letras. Leia devagar e observe cada parte.'),
('idoso', 3, 'A palavra “idoso” tem 5 letras. Leia devagar e observe cada parte.'),
('homem', 3, 'A palavra “homem” tem 5 letras. Leia devagar e observe cada parte.'),
('mulher', 3, 'A palavra “mulher” tem 6 letras. Leia devagar e observe cada parte.'),
('senhor', 3, 'A palavra “senhor” tem 6 letras. Leia devagar e observe cada parte.'),
('senhora', 3, 'A palavra “senhora” tem 7 letras. Leia devagar e observe cada parte.'),
('trabalho', 3, 'A palavra “trabalho” tem 8 letras. Leia devagar e observe cada parte.'),
('emprego', 3, 'A palavra “emprego” tem 7 letras. Leia devagar e observe cada parte.'),
('dinheiro', 3, 'A palavra “dinheiro” tem 8 letras. Leia devagar e observe cada parte.'),
('preço', 3, 'A palavra “preço” tem 5 letras. Leia devagar e observe cada parte.'),
('compra', 3, 'A palavra “compra” tem 6 letras. Leia devagar e observe cada parte.'),
('venda', 3, 'A palavra “venda” tem 5 letras. Leia devagar e observe cada parte.'),
('presente', 3, 'A palavra “presente” tem 8 letras. Leia devagar e observe cada parte.'),
('ajuda', 3, 'A palavra “ajuda” tem 5 letras. Leia devagar e observe cada parte.'),
('abraço', 3, 'A palavra “abraço” tem 6 letras. Leia devagar e observe cada parte.'),
('carinho', 3, 'A palavra “carinho” tem 7 letras. Leia devagar e observe cada parte.'),
('amor', 3, 'A palavra “amor” tem 4 letras. Leia devagar e observe cada parte.'),
('amizade', 3, 'A palavra “amizade” tem 7 letras. Leia devagar e observe cada parte.'),
('alegria', 3, 'A palavra “alegria” tem 7 letras. Leia devagar e observe cada parte.'),
('tristeza', 3, 'A palavra “tristeza” tem 8 letras. Leia devagar e observe cada parte.'),
('medo', 3, 'A palavra “medo” tem 4 letras. Leia devagar e observe cada parte.'),
('paz', 3, 'A palavra “paz” tem 3 letras. Leia devagar e observe cada parte.'),
('esperança', 3, 'A palavra “esperança” tem 9 letras. Leia devagar e observe cada parte.'),
('felicidade', 3, 'A palavra “felicidade” tem 10 letras. Leia devagar e observe cada parte.'),
('saudade', 3, 'A palavra “saudade” tem 7 letras. Leia devagar e observe cada parte.'),
('conversa', 3, 'A palavra “conversa” tem 8 letras. Leia devagar e observe cada parte.'),
('história', 3, 'A palavra “história” tem 8 letras. Leia devagar e observe cada parte.'),
('música', 3, 'A palavra “música” tem 6 letras. Leia devagar e observe cada parte.'),
('festa', 3, 'A palavra “festa” tem 5 letras. Leia devagar e observe cada parte.'),
('aniversário', 3, 'A palavra “aniversário” tem 11 letras. Leia devagar e observe cada parte.'),
('passeio', 3, 'A palavra “passeio” tem 7 letras. Leia devagar e observe cada parte.'),
('viagem', 3, 'A palavra “viagem” tem 6 letras. Leia devagar e observe cada parte.'),
('visita', 3, 'A palavra “visita” tem 6 letras. Leia devagar e observe cada parte.'),
('celular', 3, 'A palavra “celular” tem 7 letras. Leia devagar e observe cada parte.'),
('mensagem', 3, 'A palavra “mensagem” tem 8 letras. Leia devagar e observe cada parte.'),
('televisão', 3, 'A palavra “televisão” tem 9 letras. Leia devagar e observe cada parte.'),
('rádio', 3, 'A palavra “rádio” tem 5 letras. Leia devagar e observe cada parte.'),
('computador', 3, 'A palavra “computador” tem 10 letras. Leia devagar e observe cada parte.'),
('internet', 3, 'A palavra “internet” tem 8 letras. Leia devagar e observe cada parte.'),
('senha', 3, 'A palavra “senha” tem 5 letras. Leia devagar e observe cada parte.'),
('aplicativo', 3, 'A palavra “aplicativo” tem 10 letras. Leia devagar e observe cada parte.'),
('botão', 3, 'A palavra “botão” tem 5 letras. Leia devagar e observe cada parte.'),
('teclado', 3, 'A palavra “teclado” tem 7 letras. Leia devagar e observe cada parte.'),
('calendário', 3, 'A palavra “calendário” tem 10 letras. Leia devagar e observe cada parte.'),
('documento', 3, 'A palavra “documento” tem 9 letras. Leia devagar e observe cada parte.'),
('endereço', 3, 'A palavra “endereço” tem 8 letras. Leia devagar e observe cada parte.'),
('limpa', 3, 'A palavra “limpa” tem 5 letras. Leia devagar e observe cada parte.'),
('suja', 3, 'A palavra “suja” tem 4 letras. Leia devagar e observe cada parte.'),
('aberto', 3, 'A palavra “aberto” tem 6 letras. Leia devagar e observe cada parte.'),
('fechado', 3, 'A palavra “fechado” tem 7 letras. Leia devagar e observe cada parte.'),
('cheio', 3, 'A palavra “cheio” tem 5 letras. Leia devagar e observe cada parte.'),
('vazio', 3, 'A palavra “vazio” tem 5 letras. Leia devagar e observe cada parte.'),
('perto', 3, 'A palavra “perto” tem 5 letras. Leia devagar e observe cada parte.'),
('longe', 3, 'A palavra “longe” tem 5 letras. Leia devagar e observe cada parte.'),
('dentro', 3, 'A palavra “dentro” tem 6 letras. Leia devagar e observe cada parte.'),
('fora', 3, 'A palavra “fora” tem 4 letras. Leia devagar e observe cada parte.'),
('cima', 3, 'A palavra “cima” tem 4 letras. Leia devagar e observe cada parte.'),
('baixo', 3, 'A palavra “baixo” tem 5 letras. Leia devagar e observe cada parte.'),
('esquerda', 3, 'A palavra “esquerda” tem 8 letras. Leia devagar e observe cada parte.'),
('direita', 3, 'A palavra “direita” tem 7 letras. Leia devagar e observe cada parte.'),
('primeiro', 3, 'A palavra “primeiro” tem 8 letras. Leia devagar e observe cada parte.'),
('último', 3, 'A palavra “último” tem 6 letras. Leia devagar e observe cada parte.'),
('fácil', 3, 'A palavra “fácil” tem 5 letras. Leia devagar e observe cada parte.'),
('difícil', 3, 'A palavra “difícil” tem 7 letras. Leia devagar e observe cada parte.'),
('certo', 3, 'A palavra “certo” tem 5 letras. Leia devagar e observe cada parte.'),
('errado', 3, 'A palavra “errado” tem 6 letras. Leia devagar e observe cada parte.'),
('bonito', 3, 'A palavra “bonito” tem 6 letras. Leia devagar e observe cada parte.'),
('bonita', 3, 'A palavra “bonita” tem 6 letras. Leia devagar e observe cada parte.'),
('rápido', 4, 'A palavra “rápido” tem 6 letras. Leia devagar e observe cada parte.'),
('devagar', 4, 'A palavra “devagar” tem 7 letras. Leia devagar e observe cada parte.'),
('escrever', 4, 'A palavra “escrever” tem 8 letras. Leia devagar e observe cada parte.'),
('ler', 4, 'A palavra “ler” tem 3 letras. Leia devagar e observe cada parte.'),
('falar', 4, 'A palavra “falar” tem 5 letras. Leia devagar e observe cada parte.'),
('ouvir', 4, 'A palavra “ouvir” tem 5 letras. Leia devagar e observe cada parte.'),
('escutar', 4, 'A palavra “escutar” tem 7 letras. Leia devagar e observe cada parte.'),
('pensar', 4, 'A palavra “pensar” tem 6 letras. Leia devagar e observe cada parte.'),
('aprender', 4, 'A palavra “aprender” tem 8 letras. Leia devagar e observe cada parte.'),
('ensinar', 4, 'A palavra “ensinar” tem 7 letras. Leia devagar e observe cada parte.'),
('estudar', 4, 'A palavra “estudar” tem 7 letras. Leia devagar e observe cada parte.'),
('brincar', 4, 'A palavra “brincar” tem 7 letras. Leia devagar e observe cada parte.'),
('caminhar', 4, 'A palavra “caminhar” tem 8 letras. Leia devagar e observe cada parte.'),
('andar', 4, 'A palavra “andar” tem 5 letras. Leia devagar e observe cada parte.'),
('correr', 4, 'A palavra “correr” tem 6 letras. Leia devagar e observe cada parte.'),
('sentar', 4, 'A palavra “sentar” tem 6 letras. Leia devagar e observe cada parte.'),
('levantar', 4, 'A palavra “levantar” tem 8 letras. Leia devagar e observe cada parte.'),
('dormir', 4, 'A palavra “dormir” tem 6 letras. Leia devagar e observe cada parte.'),
('acordar', 4, 'A palavra “acordar” tem 7 letras. Leia devagar e observe cada parte.'),
('comer', 4, 'A palavra “comer” tem 5 letras. Leia devagar e observe cada parte.'),
('beber', 4, 'A palavra “beber” tem 5 letras. Leia devagar e observe cada parte.'),
('abrir', 4, 'A palavra “abrir” tem 5 letras. Leia devagar e observe cada parte.'),
('fechar', 4, 'A palavra “fechar” tem 6 letras. Leia devagar e observe cada parte.'),
('ligar', 4, 'A palavra “ligar” tem 5 letras. Leia devagar e observe cada parte.'),
('desligar', 4, 'A palavra “desligar” tem 8 letras. Leia devagar e observe cada parte.'),
('entrar', 4, 'A palavra “entrar” tem 6 letras. Leia devagar e observe cada parte.'),
('sair', 4, 'A palavra “sair” tem 4 letras. Leia devagar e observe cada parte.'),
('chegar', 4, 'A palavra “chegar” tem 6 letras. Leia devagar e observe cada parte.'),
('voltar', 4, 'A palavra “voltar” tem 6 letras. Leia devagar e observe cada parte.'),
('buscar', 4, 'A palavra “buscar” tem 6 letras. Leia devagar e observe cada parte.'),
('levar', 4, 'A palavra “levar” tem 5 letras. Leia devagar e observe cada parte.'),
('trazer', 4, 'A palavra “trazer” tem 6 letras. Leia devagar e observe cada parte.'),
('olhar', 4, 'A palavra “olhar” tem 5 letras. Leia devagar e observe cada parte.'),
('ver', 4, 'A palavra “ver” tem 3 letras. Leia devagar e observe cada parte.'),
('encontrar', 4, 'A palavra “encontrar” tem 9 letras. Leia devagar e observe cada parte.'),
('perder', 4, 'A palavra “perder” tem 6 letras. Leia devagar e observe cada parte.'),
('ganhar', 4, 'A palavra “ganhar” tem 6 letras. Leia devagar e observe cada parte.'),
('gostar', 4, 'A palavra “gostar” tem 6 letras. Leia devagar e observe cada parte.'),
('querer', 4, 'A palavra “querer” tem 6 letras. Leia devagar e observe cada parte.'),
('precisar', 4, 'A palavra “precisar” tem 8 letras. Leia devagar e observe cada parte.'),
('poder', 4, 'A palavra “poder” tem 5 letras. Leia devagar e observe cada parte.'),
('fazer', 4, 'A palavra “fazer” tem 5 letras. Leia devagar e observe cada parte.'),
('dizer', 4, 'A palavra “dizer” tem 5 letras. Leia devagar e observe cada parte.'),
('saber', 4, 'A palavra “saber” tem 5 letras. Leia devagar e observe cada parte.'),
('conhecer', 4, 'A palavra “conhecer” tem 8 letras. Leia devagar e observe cada parte.'),
('lembrar', 4, 'A palavra “lembrar” tem 7 letras. Leia devagar e observe cada parte.'),
('esquecer', 4, 'A palavra “esquecer” tem 8 letras. Leia devagar e observe cada parte.'),
('esperar', 4, 'A palavra “esperar” tem 7 letras. Leia devagar e observe cada parte.'),
('ajudar', 4, 'A palavra “ajudar” tem 6 letras. Leia devagar e observe cada parte.'),
('cuidar', 4, 'A palavra “cuidar” tem 6 letras. Leia devagar e observe cada parte.'),
('lavar', 4, 'A palavra “lavar” tem 5 letras. Leia devagar e observe cada parte.'),
('varrer', 4, 'A palavra “varrer” tem 6 letras. Leia devagar e observe cada parte.'),
('cozinhar', 4, 'A palavra “cozinhar” tem 8 letras. Leia devagar e observe cada parte.'),
('comprar', 4, 'A palavra “comprar” tem 7 letras. Leia devagar e observe cada parte.'),
('vender', 4, 'A palavra “vender” tem 6 letras. Leia devagar e observe cada parte.'),
('pagar', 4, 'A palavra “pagar” tem 5 letras. Leia devagar e observe cada parte.'),
('receber', 4, 'A palavra “receber” tem 7 letras. Leia devagar e observe cada parte.'),
('trabalhar', 4, 'A palavra “trabalhar” tem 9 letras. Leia devagar e observe cada parte.'),
('descansar', 4, 'A palavra “descansar” tem 9 letras. Leia devagar e observe cada parte.'),
('sorrir', 4, 'A palavra “sorrir” tem 6 letras. Leia devagar e observe cada parte.'),
('chorar', 4, 'A palavra “chorar” tem 6 letras. Leia devagar e observe cada parte.'),
('cantar', 4, 'A palavra “cantar” tem 6 letras. Leia devagar e observe cada parte.'),
('dançar', 4, 'A palavra “dançar” tem 6 letras. Leia devagar e observe cada parte.'),
('conversar', 4, 'A palavra “conversar” tem 9 letras. Leia devagar e observe cada parte.'),
('chamar', 4, 'A palavra “chamar” tem 6 letras. Leia devagar e observe cada parte.'),
('responder', 4, 'A palavra “responder” tem 9 letras. Leia devagar e observe cada parte.'),
('explicar', 4, 'A palavra “explicar” tem 8 letras. Leia devagar e observe cada parte.'),
('perguntar', 4, 'A palavra “perguntar” tem 9 letras. Leia devagar e observe cada parte.'),
('entender', 4, 'A palavra “entender” tem 8 letras. Leia devagar e observe cada parte.'),
('tentar', 4, 'A palavra “tentar” tem 6 letras. Leia devagar e observe cada parte.'),
('conseguir', 4, 'A palavra “conseguir” tem 9 letras. Leia devagar e observe cada parte.'),
('começar', 4, 'A palavra “começar” tem 7 letras. Leia devagar e observe cada parte.'),
('terminar', 4, 'A palavra “terminar” tem 8 letras. Leia devagar e observe cada parte.'),
('repetir', 4, 'A palavra “repetir” tem 7 letras. Leia devagar e observe cada parte.'),
('escolher', 4, 'A palavra “escolher” tem 8 letras. Leia devagar e observe cada parte.'),
('usar', 4, 'A palavra “usar” tem 4 letras. Leia devagar e observe cada parte.'),
('guardar', 4, 'A palavra “guardar” tem 7 letras. Leia devagar e observe cada parte.'),
('organizar', 4, 'A palavra “organizar” tem 9 letras. Leia devagar e observe cada parte.'),
('visitar', 4, 'A palavra “visitar” tem 7 letras. Leia devagar e observe cada parte.'),
('viajar', 4, 'A palavra “viajar” tem 6 letras. Leia devagar e observe cada parte.'),
('morar', 4, 'A palavra “morar” tem 5 letras. Leia devagar e observe cada parte.'),
('viver', 4, 'A palavra “viver” tem 5 letras. Leia devagar e observe cada parte.'),
('crescer', 4, 'A palavra “crescer” tem 7 letras. Leia devagar e observe cada parte.'),
('nascer', 4, 'A palavra “nascer” tem 6 letras. Leia devagar e observe cada parte.'),
('morrer', 4, 'A palavra “morrer” tem 6 letras. Leia devagar e observe cada parte.'),
('agradecer', 4, 'A palavra “agradecer” tem 9 letras. Leia devagar e observe cada parte.'),
('favor', 4, 'A palavra “favor” tem 5 letras. Leia devagar e observe cada parte.'),
('obrigado', 4, 'A palavra “obrigado” tem 8 letras. Leia devagar e observe cada parte.'),
('obrigada', 4, 'A palavra “obrigada” tem 8 letras. Leia devagar e observe cada parte.'),
('desculpa', 4, 'A palavra “desculpa” tem 8 letras. Leia devagar e observe cada parte.'),
('licença', 5, 'A palavra “licença” tem 7 letras. Leia devagar e observe cada parte.'),
('boa', 5, 'A palavra “boa” tem 3 letras. Leia devagar e observe cada parte.'),
('até', 5, 'A palavra “até” tem 3 letras. Leia devagar e observe cada parte.'),
('logo', 5, 'A palavra “logo” tem 4 letras. Leia devagar e observe cada parte.'),
('melhor', 5, 'A palavra “melhor” tem 6 letras. Leia devagar e observe cada parte.'),
('pior', 5, 'A palavra “pior” tem 4 letras. Leia devagar e observe cada parte.'),
('feliz', 5, 'A palavra “feliz” tem 5 letras. Leia devagar e observe cada parte.'),
('triste', 5, 'A palavra “triste” tem 6 letras. Leia devagar e observe cada parte.'),
('cansado', 5, 'A palavra “cansado” tem 7 letras. Leia devagar e observe cada parte.'),
('cansada', 5, 'A palavra “cansada” tem 7 letras. Leia devagar e observe cada parte.'),
('alegre', 5, 'A palavra “alegre” tem 6 letras. Leia devagar e observe cada parte.'),
('calmo', 5, 'A palavra “calmo” tem 5 letras. Leia devagar e observe cada parte.'),
('calma', 5, 'A palavra “calma” tem 5 letras. Leia devagar e observe cada parte.'),
('seguro', 5, 'A palavra “seguro” tem 6 letras. Leia devagar e observe cada parte.'),
('segura', 5, 'A palavra “segura” tem 6 letras. Leia devagar e observe cada parte.'),
('simples', 5, 'A palavra “simples” tem 7 letras. Leia devagar e observe cada parte.'),
('importante', 5, 'A palavra “importante” tem 10 letras. Leia devagar e observe cada parte.'),
('necessário', 5, 'A palavra “necessário” tem 10 letras. Leia devagar e observe cada parte.'),
('brasileira', 5, 'A palavra “brasileira” tem 10 letras. Leia devagar e observe cada parte.'),
('português', 5, 'A palavra “português” tem 9 letras. Leia devagar e observe cada parte.'),
('frase', 5, 'A palavra “frase” tem 5 letras. Leia devagar e observe cada parte.'),
('texto', 5, 'A palavra “texto” tem 5 letras. Leia devagar e observe cada parte.'),
('escrita', 5, 'A palavra “escrita” tem 7 letras. Leia devagar e observe cada parte.'),
('leitura', 5, 'A palavra “leitura” tem 7 letras. Leia devagar e observe cada parte.'),
('exercício', 5, 'A palavra “exercício” tem 9 letras. Leia devagar e observe cada parte.'),
('resposta', 5, 'A palavra “resposta” tem 8 letras. Leia devagar e observe cada parte.'),
('pergunta', 5, 'A palavra “pergunta” tem 8 letras. Leia devagar e observe cada parte.'),
('correto', 5, 'A palavra “correto” tem 7 letras. Leia devagar e observe cada parte.'),
('correta', 5, 'A palavra “correta” tem 7 letras. Leia devagar e observe cada parte.'),
('incorreto', 5, 'A palavra “incorreto” tem 9 letras. Leia devagar e observe cada parte.'),
('incorreta', 5, 'A palavra “incorreta” tem 9 letras. Leia devagar e observe cada parte.'),
('som', 5, 'A palavra “som” tem 3 letras. Leia devagar e observe cada parte.'),
('voz', 5, 'A palavra “voz” tem 3 letras. Leia devagar e observe cada parte.'),
('áudio', 5, 'A palavra “áudio” tem 5 letras. Leia devagar e observe cada parte.'),
('silêncio', 5, 'A palavra “silêncio” tem 8 letras. Leia devagar e observe cada parte.'),
('volume', 5, 'A palavra “volume” tem 6 letras. Leia devagar e observe cada parte.'),
('claramente', 5, 'A palavra “claramente” tem 10 letras. Leia devagar e observe cada parte.'),
('sílaba', 5, 'A palavra “sílaba” tem 6 letras. Leia devagar e observe cada parte.'),
('vogal', 5, 'A palavra “vogal” tem 5 letras. Leia devagar e observe cada parte.'),
('consoante', 5, 'A palavra “consoante” tem 9 letras. Leia devagar e observe cada parte.'),
('acento', 5, 'A palavra “acento” tem 6 letras. Leia devagar e observe cada parte.'),
('pontuação', 5, 'A palavra “pontuação” tem 9 letras. Leia devagar e observe cada parte.'),
('plural', 5, 'A palavra “plural” tem 6 letras. Leia devagar e observe cada parte.'),
('singular', 5, 'A palavra “singular” tem 8 letras. Leia devagar e observe cada parte.'),
('masculino', 5, 'A palavra “masculino” tem 9 letras. Leia devagar e observe cada parte.'),
('feminino', 5, 'A palavra “feminino” tem 8 letras. Leia devagar e observe cada parte.'),
('verbo', 5, 'A palavra “verbo” tem 5 letras. Leia devagar e observe cada parte.'),
('substantivo', 5, 'A palavra “substantivo” tem 11 letras. Leia devagar e observe cada parte.'),
('adjetivo', 5, 'A palavra “adjetivo” tem 8 letras. Leia devagar e observe cada parte.'),
('saudação', 5, 'A palavra “saudação” tem 8 letras. Leia devagar e observe cada parte.'),
('gentileza', 5, 'A palavra “gentileza” tem 9 letras. Leia devagar e observe cada parte.'),
('respeito', 5, 'A palavra “respeito” tem 8 letras. Leia devagar e observe cada parte.'),
('atenção', 5, 'A palavra “atenção” tem 7 letras. Leia devagar e observe cada parte.'),
('paciência', 5, 'A palavra “paciência” tem 9 letras. Leia devagar e observe cada parte.'),
('coragem', 5, 'A palavra “coragem” tem 7 letras. Leia devagar e observe cada parte.'),
('confiança', 5, 'A palavra “confiança” tem 9 letras. Leia devagar e observe cada parte.'),
('memória', 5, 'A palavra “memória” tem 7 letras. Leia devagar e observe cada parte.'),
('cuidado', 5, 'A palavra “cuidado” tem 7 letras. Leia devagar e observe cada parte.'),
('limpeza', 5, 'A palavra “limpeza” tem 7 letras. Leia devagar e observe cada parte.'),
('conforto', 5, 'A palavra “conforto” tem 8 letras. Leia devagar e observe cada parte.'),
('alimento', 5, 'A palavra “alimento” tem 8 letras. Leia devagar e observe cada parte.'),
('bebida', 5, 'A palavra “bebida” tem 6 letras. Leia devagar e observe cada parte.'),
('natureza', 5, 'A palavra “natureza” tem 8 letras. Leia devagar e observe cada parte.'),
('estação', 5, 'A palavra “estação” tem 7 letras. Leia devagar e observe cada parte.'),
('primavera', 5, 'A palavra “primavera” tem 9 letras. Leia devagar e observe cada parte.'),
('verão', 5, 'A palavra “verão” tem 5 letras. Leia devagar e observe cada parte.'),
('outono', 5, 'A palavra “outono” tem 6 letras. Leia devagar e observe cada parte.'),
('inverno', 5, 'A palavra “inverno” tem 7 letras. Leia devagar e observe cada parte.'),
('segunda', 5, 'A palavra “segunda” tem 7 letras. Leia devagar e observe cada parte.'),
('terça', 5, 'A palavra “terça” tem 5 letras. Leia devagar e observe cada parte.'),
('quarta', 5, 'A palavra “quarta” tem 6 letras. Leia devagar e observe cada parte.'),
('quinta', 5, 'A palavra “quinta” tem 6 letras. Leia devagar e observe cada parte.'),
('sexta', 5, 'A palavra “sexta” tem 5 letras. Leia devagar e observe cada parte.'),
('sábado', 5, 'A palavra “sábado” tem 6 letras. Leia devagar e observe cada parte.'),
('domingo', 5, 'A palavra “domingo” tem 7 letras. Leia devagar e observe cada parte.'),
('janeiro', 5, 'A palavra “janeiro” tem 7 letras. Leia devagar e observe cada parte.'),
('fevereiro', 5, 'A palavra “fevereiro” tem 9 letras. Leia devagar e observe cada parte.'),
('março', 5, 'A palavra “março” tem 5 letras. Leia devagar e observe cada parte.'),
('abril', 5, 'A palavra “abril” tem 5 letras. Leia devagar e observe cada parte.'),
('maio', 5, 'A palavra “maio” tem 4 letras. Leia devagar e observe cada parte.'),
('junho', 5, 'A palavra “junho” tem 5 letras. Leia devagar e observe cada parte.'),
('julho', 5, 'A palavra “julho” tem 5 letras. Leia devagar e observe cada parte.'),
('agosto', 5, 'A palavra “agosto” tem 6 letras. Leia devagar e observe cada parte.'),
('setembro', 5, 'A palavra “setembro” tem 8 letras. Leia devagar e observe cada parte.'),
('outubro', 5, 'A palavra “outubro” tem 7 letras. Leia devagar e observe cada parte.'),
('novembro', 5, 'A palavra “novembro” tem 8 letras. Leia devagar e observe cada parte.'),
('dezembro', 5, 'A palavra “dezembro” tem 8 letras. Leia devagar e observe cada parte.')
on conflict (text) do nothing;

-- Depois de criar sua conta, promova seu perfil com o UUID da conta:
-- update public.profiles set role = 'admin' where id = 'UUID_DA_CONTA';
