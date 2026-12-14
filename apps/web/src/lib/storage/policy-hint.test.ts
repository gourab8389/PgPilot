import {describe,it,expect} from 'vitest';
import {policyDenyHint} from '@/components/projects/storage/access-policies';
describe('policy denial guidance',()=>{
 it('suggests an explicit policy for NONE',()=>expect(policyDenyHint('NONE','anon','READ')).toContain('Change READ from NONE'));
 it('asks anonymous testers for the owner identity',()=>expect(policyDenyHint('OWNER_ONLY','anon','READ')).toContain('Choose authenticated'));
 it('explains ownerless files for an authenticated tester',()=>expect(policyDenyHint('OWNER_ONLY','authenticated','READ')).toContain('ownerless files'));
});
