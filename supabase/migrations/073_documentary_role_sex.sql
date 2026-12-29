begin;
-- Evidência recalculada quando uma ocorrência muda de papel ou de pessoa.
create or replace view public.person_documentary_role_sex
with (security_invoker = true) as
with evidence as (
    select mention.person_id, mention.record_id, mention.id as mention_id, role_sex.sex
    from public.record_persons mention
    join (values
        ('mother', 'feminino'), ('maternal_grandmother', 'feminino'),
        ('paternal_grandmother', 'feminino'), ('godmother', 'feminino'),
        ('spouse_b', 'feminino'), ('late_wife', 'feminino'),
        ('spouse_a_mother', 'feminino'), ('spouse_b_mother', 'feminino'),
        ('father', 'masculino'), ('maternal_grandfather', 'masculino'),
        ('paternal_grandfather', 'masculino'), ('godfather', 'masculino'),
        ('scribe', 'masculino'), ('spouse_a', 'masculino'), ('late_husband', 'masculino'),
        ('spouse_a_father', 'masculino'), ('spouse_b_father', 'masculino')
    ) role_sex(role, sex) on role_sex.role = mention.role
    where mention.person_id is not null
)
select person_id, min(sex) as sex,
       array_agg(distinct record_id order by record_id) as source_record_ids,
       array_agg(mention_id order by mention_id) as source_mention_ids
from evidence
group by person_id
having count(distinct sex) = 1;
revoke all on public.person_documentary_role_sex from public, anon, authenticated;
grant select on public.person_documentary_role_sex to service_role;
notify pgrst, 'reload schema';
commit;
