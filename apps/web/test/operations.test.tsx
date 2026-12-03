import { afterEach,expect,it,vi } from 'vitest'
import { render,screen,fireEvent,cleanup } from '@testing-library/react'
import { OperationsPanel } from '../src/features/admin/OperationsPanel'

const status={lastMaintenanceAt:null,overdue:true,databaseBytes:12000000,storageBytes:0,capacityWarning:false,capacityBlocked:false,activeProviderCalls:0,quotas:[],cooldowns:[]}
afterEach(()=>{cleanup();vi.unstubAllGlobals()})

it('maintenance retries an uncertain result with the same UUID and reports real batch counts',async()=>{
 const ids:string[]=[]
 vi.stubGlobal('fetch',vi.fn(async(_url:string,options:RequestInit)=>{
   if(options.method==='GET')return Response.json(status)
   ids.push(JSON.parse(String(options.body)).requestId)
   if(ids.length===1)throw new Error('Lost response after commit')
   return Response.json({deletedLogs:500,deletedAudit:2,more:true,status})
 }))
 render(<OperationsPanel token="synthetic-admin" maintenance />)
 await screen.findByText(/Retention maintenance is overdue/)
 fireEvent.click(screen.getByRole('button',{name:'Run retention maintenance'}))
 await screen.findByRole('alert')
 fireEvent.click(screen.getByRole('button',{name:'Run retention maintenance'}))
 expect(await screen.findByText(/Removed 500 request logs and 2 audit records/)).toBeTruthy()
 expect(ids).toHaveLength(2);expect(ids[0]).toBe(ids[1])
})

it('archiving requires exact confirmation and sends the captured epoch',async()=>{
 const posts:Record<string,unknown>[]=[]
 vi.stubGlobal('fetch',vi.fn(async(_url:string,options:RequestInit)=>{
   if(options.method==='GET')return Response.json(status)
   posts.push(JSON.parse(String(options.body)))
   return Response.json({archivedReleaseIds:[],deletedEmbeddings:0,status})
 }))
 render(<OperationsPanel token="synthetic-admin" archiveEpoch={7} />)
 const button=screen.getByRole('button',{name:'Archive excess releases'}) as HTMLButtonElement
 expect(button.disabled).toBe(true)
 fireEvent.change(screen.getByLabelText('Type ARCHIVE to remove older release memberships'),{target:{value:'archive'}})
 expect(button.disabled).toBe(true)
 fireEvent.change(screen.getByLabelText('Type ARCHIVE to remove older release memberships'),{target:{value:'ARCHIVE'}})
 fireEvent.click(button)
 await screen.findByText(/Archived 0 older releases/)
 expect(posts[0]).toMatchObject({expectedEpoch:7,confirmation:'ARCHIVE'})
})
