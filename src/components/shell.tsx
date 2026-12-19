import Link from 'next/link';
import { Building2, ChevronDown, LogOut, ShieldCheck, LayoutDashboard, Users, Clock3, Inbox, FolderKanban, Wallet, FileText, Settings, UserRound, Timer, ListChecks, CalendarCheck } from 'lucide-react';
import { Brand } from './ui';
import { logout } from '@/modules/identity/actions';
import type { Company, Membership, Profile } from '@/shared/types';
import type { ReactNode } from 'react';

const adminLinks = [
  ['','Inicio',LayoutDashboard], ['trabajadores','Trabajadores',Users], ['asistencia','Asistencia',Clock3],
  ['horas-extra','Horas extra',Timer], ['solicitudes','Solicitudes',Inbox], ['proyectos','Proyectos',FolderKanban],
  ['remuneraciones','Cierre del mes',CalendarCheck], ['administracion','Administración',Settings]
] as const;
const workerLinks = [['','Inicio',LayoutDashboard],['jornada','Mi asistencia',Clock3],['horas-extra','Mis horas extra',Timer],['solicitudes','Solicitudes',Inbox],['remuneracion','Mi sueldo',Wallet],['mi-mes','Mi mes',ListChecks],['documentos','Documentos',FileText],['perfil','Perfil',UserRound]] as const;
export function Shell({ company, membership, profile, section, children }: { company: Company; membership: Membership; profile: Profile|null; section: string; children: ReactNode }) {
  const worker = membership.role_code === 'EMPLOYEE';
  const links = worker ? workerLinks : membership.role_code === 'SUPERVISOR' ? adminLinks.filter(x => ['','asistencia','horas-extra','solicitudes','proyectos'].includes(x[0])) : adminLinks;
  const name = profile?.display_name ?? 'Mi cuenta';
  return <div className={`app-shell ${worker ? 'worker-shell' : ''}`}>
    <a href="#contenido" className="skip-link">Saltar al contenido</a>
    <aside className="sidebar">
      <Brand light/>
      <Link href="/seleccionar-empresa?cambiar=1" className="company-switch"><Building2 size={20}/><span>{company.display_name}<small>Cambiar empresa</small></span><ChevronDown size={16}/></Link>
      <div className="sidebar-label">{worker ? 'MI ESPACIO' : 'ESPACIO DE TRABAJO'}</div>
      <nav aria-label={worker ? 'Portal trabajador' : 'Navegación administrativa'}>{links.map(([path,label,Icon]) => <Link key={path} href={`/empresas/${company.id}${path ? `/${path}` : ''}`} aria-current={path === section ? 'page' : undefined}><Icon size={19}/>{label}</Link>)}</nav>
      <div className="sidebar-bottom"><ShieldCheck size={18}/><span>Contexto protegido<small>Permisos por empresa</small></span></div>
    </aside>
    <div className="app-main">
      <header className="topbar"><span className="topbar-company"><Building2 size={17}/>{company.legal_name}</span><div className="account"><span className="avatar">{name.slice(0,1).toUpperCase()}</span><span>{name}<small>{membership.role_code.replaceAll('_',' ')}</small></span><form action={logout}><button className="icon-button" aria-label="Cerrar sesión" title="Cerrar sesión"><LogOut size={18}/></button></form></div></header>
      <main id="contenido" className="workspace">{children}</main>
      <footer className="app-footer">Nexo Laboral<span>{company.currency} · {company.timezone}</span></footer>
    </div>
  </div>;
}
