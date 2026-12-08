import type { Hono } from 'hono';
import type { KeyValueStore } from '../../src/server/ports/kv';
import { settleIsland } from '../../src/server/services/ecoService';
import { businessRecordKey, parseBusinessRecord } from '../../src/server/services/businessService';
import { islandKey, loadIsland } from '../../src/server/services/islandService';
import { withLock, islandLock } from '../../src/server/services/lock';
import { commitPropertyTrade, PropertyTradeError, type PropertyPlayer } from '../../src/server/services/propertyTrade';
import { TWINWATER_POST } from './twinwater';

const day = 86_400_000;

// Settle the last completed slice for the outgoing operator, even after a long absence.
export function changeTenant(kv:KeyValueStore, at:number, applicant?:PropertyPlayer, offer?:{ objectId?:unknown; revision?:unknown }) {
  return withLock(kv,islandLock(TWINWATER_POST),async () => {
    const island = await loadIsland(kv,TWINWATER_POST);
    const rental = island?.rental;
    if (!island || !rental) throw new PropertyTradeError('not_found','Shop not found.');
    if (!applicant && (!rental.tenant || rental.tenant.until > at)) return;
    if (applicant) {
      if (offer?.objectId !== rental.objectId) throw new PropertyTradeError('not_found','Shop not found.');
      if (rental.tenant?.id === applicant.id && rental.tenant.until > at) return;
      if (offer?.revision !== island.revision || rental.tenant) throw new PropertyTradeError('conflict','The rental offer changed. Reopen this shop.');
      if (rental.landlord === applicant.id) throw new PropertyTradeError('forbidden','You already own this shop.');
    }
    await settleIsland(kv,island,applicant ? at : rental.tenant!.until);
    const key = businessRecordKey(island.id,rental.objectId);
    const raw = await kv.get(key);
    const license = parseBusinessRecord(raw,rental.objectId);
    if (!license || license.operatorId !== (rental.tenant?.id ?? rental.landlord))
      throw new PropertyTradeError('conflict','The operating license changed.');
    const operator = applicant ?? {id:rental.landlord,name:rental.landlordName};
    const nextRental = { ...rental };
    if (applicant) nextRental.tenant = { ...operator, until:at+day };
    else delete nextRental.tenant;
    const next = { ...island,rental:nextRental,revision:island.revision+1 };
    const nextLicense = JSON.stringify({ ...license,operatorId:operator.id,operatorName:operator.name });
    if (applicant) {
      await commitPropertyTrade(kv,island,next,{[key]:raw},{[key]:nextLicense},applicant.id,rental.price,rental.landlord);
    } else {
      const state = islandKey(island.id);
      if (!await kv.compareAndSet({[state]:JSON.stringify(island),[key]:raw},{[state]:JSON.stringify(next),[key]:nextLicense}))
        throw new PropertyTradeError('conflict','The operating license changed.');
    }
  });
}

export function mountRentals(app:Hono,kv:KeyValueStore,clock:()=>number,defaultPost:string) {
  const post = (req:Request) => req.headers.get('x-dev-post') ?? defaultPost;
  app.use('/api/*', async (c,next) => {
    if (post(c.req.raw) !== TWINWATER_POST) return next();
    // Keep operating-right changes ordered with every other request in this standalone trial.
    return withLock(kv,'twinwater:request',async () => {
      await changeTenant(kv,clock());
      await next();
    });
  });
  app.post('/api/building/rent',async c => {
    if (post(c.req.raw) !== TWINWATER_POST) return c.json({message:'No rental here.'},404);
    const name = (c.req.header('x-dev-user') ?? 'dev_builder').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,20) || 'dev_builder';
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') return c.json({message:'Choose a shop.'},400);
    try {
      await changeTenant(kv,clock(),{id:name === 'dev_builder' ? 't2_dev' : 't2_'+name,name},body);
      return c.json({ ok:true });
    } catch (error) {
      if (error instanceof PropertyTradeError) return c.json({message:error.message},error.status);
      throw error;
    }
  });
}
