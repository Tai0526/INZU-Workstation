-- ═══════════════════════════════════════════════════════════════════════════
-- 0015 · A new account can no longer choose its own role
--
-- handle_new_user() used to copy role, branch and created_by from the sign-up
-- request, which the person signing up controls. Every new account now starts
-- as a viewer. The admin-users function sets the real role afterwards, using
-- the service role, once it has checked the caller is an administrator.
--
-- ORDER MATTERS: deploy the admin-users function BEFORE running this. With the
-- old function, accounts added from the Admin page would stay viewers.
-- Existing accounts are not touched. Safe to re-run.
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, username, full_name, role, branch, must_change_password, created_by)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'username', split_part(new.email, '@', 1)),
    coalesce(new.raw_user_meta_data->>'full_name', ''),
    'viewer',
    'trident',
    true,
    ''
  )
  on conflict (id) do nothing;
  return new;
end;
$$;
