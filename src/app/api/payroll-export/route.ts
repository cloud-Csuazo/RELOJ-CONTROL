import {NextResponse} from 'next/server';
import {z} from 'zod';
import {identity,requirePermission} from '@/server/authorization';
import {AccessDenied} from '@/modules/tenancy/domain/authorization';
import {logEvent} from '@/server/logger';
import {isMonth} from '@/modules/payroll/domain';
import {loadMonth} from '@/modules/payroll/queries';
import {buildPayrollWorkbook,type CompanyMonth} from '@/modules/payroll/excel';

export const dynamic='force-dynamic';
/** XLSX del mes para una o varias empresas; cada empresa exige payroll.manage de forma independiente. */
export async function GET(request:Request){
 const url=new URL(request.url),month=url.searchParams.get('month'),companies=z.array(z.uuid()).min(1).max(10).safeParse([...new Set(url.searchParams.getAll('company'))]);
 if(!isMonth(month)||!companies.success)return NextResponse.json({error:'Parámetros no válidos.'},{status:400});
  if(!await identity())return NextResponse.json({error:'Inicia sesión nuevamente.'},{status:401});
 try{
  const data:CompanyMonth[]=[];
  for(const id of companies.data){const c=await requirePermission(id,'payroll.manage');data.push({company:c.company,month:await loadMonth(c,month)});}
  const buffer=await buildPayrollWorkbook(data,month);
  const name=`remuneraciones-${data.length===1?data[0].company.code.toLowerCase():'consolidado'}-${month}.xlsx`;
  logEvent('payroll_export','info');
  return new NextResponse(new Uint8Array(buffer),{headers:{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':`attachment; filename="${name}"`,'Cache-Control':'no-store'}});
 }catch(error){
  if(error instanceof AccessDenied)return NextResponse.json({error:'Acceso denegado.'},{status:403});
  logEvent('payroll_export_failed','warn');return NextResponse.json({error:'No pudimos generar el archivo.'},{status:500});
 }
}
