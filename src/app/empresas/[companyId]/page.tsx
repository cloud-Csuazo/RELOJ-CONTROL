import {visibleCompanyContext} from '@/server/authorization';
import {Shell} from '@/components/shell';
import {AccessDeniedView,Badge} from '@/components/ui';
import {WorkerHome} from '@/components/worker';
import {AdminHome} from '@/components/admin-month';
export const dynamic='force-dynamic';
export default async function CompanyPage({params}:{params:Promise<{companyId:string}>}){
 const {companyId}=await params,c=await visibleCompanyContext(companyId);if(!c)return <AccessDeniedView/>;
 const worker=c.membership.role_code==='EMPLOYEE';
 return <Shell {...c} section=""><div className="page-heading"><div><span className="eyebrow">{worker?'MI ESPACIO':'ESPACIO DE TRABAJO'}</span><h1>Hola, {c.profile?.display_name??'bienvenido'}</h1><p>{c.company.legal_name}</p></div><Badge>{c.company.display_name}</Badge></div>{worker?<WorkerHome c={c}/>:<AdminHome c={c}/>}</Shell>;
}
