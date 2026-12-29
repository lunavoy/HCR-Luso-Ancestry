-- Corrige o cadastro de contas (USR-01).
--
-- A migração 017 apagou public.user_info («sem autenticação ainda»), mas
-- deixou o gatilho on_auth_user_created em auth.users e a função
-- public.handle_new_user(), que insere justamente em public.user_info.
-- Resultado: toda criação de conta falhava com «Database error creating new
-- user» (500), tanto pelo cadastro público antigo como pelo convite.
--
-- O app não usa perfil próprio: o nome vem de user_metadata.display_name e
-- os níveis/permissões de app_metadata. Por isso o gatilho é removido, não recriado.

drop trigger if exists on_auth_user_created on auth.users;
drop function if exists public.handle_new_user();
