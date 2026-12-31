require('dotenv').config({path:'.env.local'});
const {Client}=require('pg');
(async()=>{
  const c=new Client({connectionString:process.env.DATABASE_URL});
  await c.connect();
  await c.query("update sessions set revoked_at = now() where id = 'e155fdfc-1eac-4b01-9822-37e0746b863c'");
  console.log('probe session revoked');
  const p = await c.query(`
    select p.provider, p.status, p.amount, (p.provider_payment_id is not null) as has_payment_id, p.created_at
    from payments p join orders o on o.id = p.order_id
    where o.order_number = 'AO-20261231-F01619'`);
  console.table(p.rows);
  await c.end();
})().catch(e=>console.error('ERR', e.message));
