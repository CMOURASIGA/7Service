-- Marcador de histórico, não é a migração original. Nunca executar.
do $$ begin raise exception 'Histórico ausente: interrompa e reconcilie antes de prosseguir'; end $$;
