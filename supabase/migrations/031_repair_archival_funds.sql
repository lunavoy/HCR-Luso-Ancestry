-- Metadados verificados contra DIGITARQ em 17/11/2026. Preserva IDs e place_id.
-- Condição pelo identificador antigo evita sobrescrever curadoria posterior.
begin;
update public.archival_funds set title='Paróquia de Santa Valha', external_id='a78533631d3d449594e9845a4b16cb1c', source_url='https://digitarq.arquivos.pt/documentDetails/a78533631d3d449594e9845a4b16cb1c' where id='818c25d7-c2a7-4539-b10b-2e554f72dc2f'::uuid and external_id='12166ed5d7a8403dbeca0df48f89e993';
update public.archival_funds set title='Paróquia de Tinhela', external_id='39c092e0317a4c3aa620000fec8f7d39', source_url='https://digitarq.arquivos.pt/documentDetails/39c092e0317a4c3aa620000fec8f7d39' where id='d8ffe6dd-0091-4ac4-b835-508f228bfc37'::uuid and external_id='63840fa38cf5453da1568ede2c08f5cb';
commit;
