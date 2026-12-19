import { FolderClock } from 'lucide-react';
import { notFound } from 'next/navigation';
import { visibleCompanyContext } from '@/server/authorization';
import { Shell } from '@/components/shell';
import { AccessDeniedView, Card, Badge } from '@/components/ui';
import { ProfileForm } from '@/components/profile-form';
import { Administration } from '@/components/administration';
import { Workforce } from '@/components/workforce';
import { Attendance } from '@/components/attendance';
import { Novelties } from '@/components/novelties';
import { MyAttendance, MyMonth, MyOvertimeSummary, MySalary } from '@/components/worker';
import { AdminAttendanceTools, Closing } from '@/components/admin-month';
import { noveltyKinds } from '@/modules/novelties/domain';
export const dynamic = 'force-dynamic';
const titles:Record<string,string>={trabajadores:'Trabajadores',asistencia:'Asistencia',jornada:'Mi asistencia','horas-extra':'Horas extra',solicitudes:'Solicitudes',novedades:'Solicitudes',proyectos:'Proyectos',remuneraciones:'Cierre del mes',remuneracion:'Mi sueldo','mi-mes':'Mi mes',liquidaciones:'Liquidaciones',reportes:'Reportes',administracion:'Administración',documentos:'Documentos',perfil:'Perfil'};
const workerSections=['jornada','horas-extra','solicitudes','novedades','remuneracion','mi-mes','documentos','perfil'];
const supervisorSections=['asistencia','horas-extra','solicitudes','novedades','proyectos','perfil'];
type Search={q?:string;status?:string;page?:string;date?:string;month?:string;kind?:string};
export default async function ModulePage({params,searchParams}:{params:Promise<{companyId:string;section:string}>;searchParams:Promise<Search>}) {
  const {companyId,section}=await params;
  if(!titles[section]) notFound();
  const context=await visibleCompanyContext(companyId);
  if(!context)return <AccessDeniedView/>;
  const role=context.membership.role_code,worker=role==='EMPLOYEE',search=await searchParams;
  if(worker&&!workerSections.includes(section)) return <AccessDeniedView/>;
  if(role==='SUPERVISOR'&&!supervisorSections.includes(section)) return <AccessDeniedView/>;
  const kind=search.kind&&search.kind in noveltyKinds?search.kind:undefined;
  let body;
  switch(section){
    case 'perfil': body=context.profile?<Card><ProfileForm profile={context.profile}/></Card>:null; break;
    case 'administracion': body=<Administration companyId={companyId}/>; break;
    case 'trabajadores': case 'proyectos': body=<Workforce companyId={companyId} section={section} search={search}/>; break;
    case 'jornada': body=<Attendance companyId={companyId} personal date={search.date} between={<MyAttendance c={context} month={search.month}/>}/>; break;
    case 'asistencia': body=<Attendance companyId={companyId} date={search.date} admin={<AdminAttendanceTools c={context}/>}/>; break;
    case 'horas-extra': body=<>{worker&&<MyOvertimeSummary c={context} month={search.month}/>}<div className="mt-6"><Novelties companyId={companyId} search={search} kind="OVERTIME" title={worker?'Mis solicitudes de horas extra':'Horas extra del período'}/></div></>; break;
    case 'solicitudes': case 'novedades': body=<Novelties companyId={companyId} search={search} kind={kind} title={worker?'Mis solicitudes':'Solicitudes del período'}/>; break;
    case 'remuneracion': body=<MySalary c={context} month={search.month}/>; break;
    case 'mi-mes': body=<MyMonth c={context} month={search.month}/>; break;
    case 'remuneraciones': body=<Closing c={context} month={search.month}/>; break;
    default: body=<Card className="placeholder"><FolderClock size={35}/><h2>Este módulo se incorporará en una próxima fase</h2><p>Todavía no hay operaciones de {titles[section].toLowerCase()} disponibles.</p></Card>;
  }
  return <Shell {...context} section={section==='novedades'?'solicitudes':section}><div className="page-heading"><div><span className="eyebrow">{context.company.display_name}</span><h1>{titles[section]}</h1></div><Badge>{worker?'Mi espacio':'Espacio de trabajo'}</Badge></div>{body}</Shell>;
}
