import 'server-only';
import ExcelJS from 'exceljs';
import type {Company} from '@/shared/types';
import type {loadMonth} from './queries';
import {readiness,sumItems} from './domain';

export type CompanyMonth={company:Company;month:Awaited<ReturnType<typeof loadMonth>>};
const kindLabels:Record<string,string>={OVERTIME:'Horas extra',EXPENSE:'Gasto empresa',REIMBURSEMENT:'Reembolso',ADVANCE:'Adelanto',ALLOWANCE:'Viático',LEAVE:'Permiso',ABSENCE:'Ausencia',OTHER:'Otro',BONUS:'Bono',ASSIGNMENT:'Asignación',OTHER_EARNING:'Otro haber',DISCOUNT:'Descuento',OTHER_DEDUCTION:'Otro descuento'};
const statusLabels:Record<string,string>={DRAFT:'Borrador',SUBMITTED:'Enviada',PENDING_REVIEW:'En revisión',APPROVED:'Aprobada',PARTIALLY_APPROVED:'Aprobada parcialmente',REJECTED:'Rechazada',PAID:'Pagada',CANCELLED:'Cancelada',DEDUCTED:'Descontada'};
const accent='FF216B60',moneyFormat='"$"#,##0;[Red]-"$"#,##0';

function header(sheet:ExcelJS.Worksheet){const row=sheet.getRow(1);row.font={bold:true,color:{argb:'FFFFFFFF'}};row.fill={type:'pattern',pattern:'solid',fgColor:{argb:accent}};row.alignment={vertical:'middle',wrapText:true};row.height=32;sheet.views=[{state:'frozen',ySplit:1}];sheet.autoFilter={from:{row:1,column:1},to:{row:1,column:sheet.columnCount}};}

/** Planilla profesional de 3 hojas: REMUNERACIONES, DETALLE y RESUMEN. Las sumas usan fórmulas. */
export async function buildPayrollWorkbook(data:CompanyMonth[],month:string){
 const book=new ExcelJS.Workbook();book.creator='Nexo Laboral';book.created=new Date();
 const pay=book.addWorksheet('REMUNERACIONES');
 pay.columns=[['Empresa',26],['Trabajador',28],['RUT',13],['Cargo',22],['Días trabajados',10],['Horas normales',10],['Horas extra',10],['Valor horas extra',14],['Sueldo base',14],['Bonos',12],['Asignaciones',13],['Viáticos',12],['Reembolsos',13],['Adelantos',13],['Descuentos',13],['Otros haberes',13],['Otros descuentos',13],['Total estimado/pagar',16]].map(([h,w])=>({header:h as string,width:w as number}));
 for(const {company,month:m} of data)for(const r of m.rows){
  const line=(k:string)=>r.estimate.lines.find(l=>l.key===k)?.amount??0,normal=Math.max(0,r.summary.workedMinutes);
  const row=pay.addRow([company.legal_name,r.employee.display_name,r.employee.rut??'',r.contract?.job_title||r.employee.job_title,r.summary.daysWorked,Math.round(normal/6)/10,Math.round(r.estimate.overtimeMinutes/6)/10,line('overtime'),line('base'),sumItems(r.items,'BONUS'),sumItems(r.items,'ASSIGNMENT'),line('allowance'),line('reimbursement'),-line('advance'),sumItems(r.items,'DISCOUNT'),sumItems(r.items,'OTHER_EARNING'),sumItems(r.items,'OTHER_DEDUCTION'),null]);
  const n=row.number;row.getCell(18).value={formula:`I${n}+H${n}+J${n}+K${n}+L${n}+M${n}+P${n}-N${n}-O${n}-Q${n}`,result:r.estimate.total};
 }
 header(pay);for(let col=8;col<=18;col++)pay.getColumn(col).numFmt=moneyFormat;
 const last=pay.rowCount;
 if(last>1){const total=pay.addRow(['TOTAL','','','',{formula:`SUM(E2:E${last})`},{formula:`SUM(F2:F${last})`},{formula:`SUM(G2:G${last})`}]);for(let col=8;col<=18;col++){const L=pay.getColumn(col).letter;total.getCell(col).value={formula:`SUM(${L}2:${L}${last})`};}total.font={bold:true};total.border={top:{style:'thin'}};}

 const detail=book.addWorksheet('DETALLE');
 detail.columns=[['Empresa',26],['Trabajador',28],['Fecha',12],['Tipo',18],['Estado',18],['Descripción',40],['Horas solicitadas',11],['Horas aprobadas',11],['Monto solicitado',14],['Monto aprobado',14],['Monto pagado',14],['Canal',14]].map(([h,w])=>({header:h as string,width:w as number}));
 for(const {company,month:m} of data)for(const r of m.rows){
  for(const n of [...r.novelties].sort((a,b)=>a.occurs_on.localeCompare(b.occurs_on)))detail.addRow([company.legal_name,r.employee.display_name,n.occurs_on,kindLabels[n.kind]??n.kind,statusLabels[n.status]??n.status,n.description,n.requested_minutes/60,n.approved_minutes/60,n.requested_amount,n.approved_amount,n.paid_amount,['EXPENSE','REIMBURSEMENT','ALLOWANCE'].includes(n.kind)?(n.reimbursement_channel==='PAYROLL'?'Remuneración':'Pago directo'):'']);
  for(const i of r.items)detail.addRow([company.legal_name,r.employee.display_name,`${month}-01`,kindLabels[i.kind],i.voided_at?'Anulado':'Vigente',i.description,null,null,i.amount,i.voided_at?0:i.amount,null,'Remuneración']);
 }
 header(detail);for(const col of [9,10,11])detail.getColumn(col).numFmt=moneyFormat;for(const col of [7,8])detail.getColumn(col).numFmt='0.0#';

 const summary=book.addWorksheet('RESUMEN');summary.columns=[{header:'Indicador',width:34},...data.map(d=>({header:d.company.display_name,width:20})),...(data.length>1?[{header:'Consolidado',width:20}]:[])];
 const metric=(label:string,values:number[],format?:string)=>{const row=summary.addRow([label,...values,...(data.length>1?[values.reduce((a,b)=>a+b,0)]:[])]);if(format)for(let c=2;c<=row.cellCount;c++)row.getCell(c).numFmt=format;return row;};
 const per=(f:(m:CompanyMonth['month'])=>number)=>data.map(d=>f(d.month)),sum=(m:CompanyMonth['month'],f:(r:CompanyMonth['month']['rows'][number])=>number)=>m.rows.reduce((a,r)=>a+f(r),0);
 const line=(k:string)=>(r:CompanyMonth['month']['rows'][number])=>r.estimate.lines.find(l=>l.key===k)?.amount??0;
 summary.addRow(['Mes',...data.map(()=>month)]);
 metric('Total remuneraciones estimadas',per(m=>sum(m,r=>r.estimate.total)),moneyFormat).font={bold:true};
 metric('Horas extra aprobadas (horas)',per(m=>Math.round(sum(m,r=>r.estimate.overtimeMinutes)/6)/10),'0.0');
 metric('Valor horas extra',per(m=>sum(m,line('overtime'))),moneyFormat);
 metric('Bonos',per(m=>sum(m,line('bonus'))),moneyFormat);
 metric('Descuentos',per(m=>-sum(m,line('discount'))-sum(m,line('other_deduction'))),moneyFormat);
 metric('Adelantos descontados',per(m=>-sum(m,line('advance'))),moneyFormat);
 metric('Reembolsos y viáticos',per(m=>sum(m,line('reimbursement'))+sum(m,line('allowance'))),moneyFormat);
 metric('Cantidad de trabajadores',per(m=>m.rows.length));
 metric('Preparación del cierre (%)',per(m=>readiness(m.rows).score));
 header(summary);summary.autoFilter=undefined as unknown as ExcelJS.AutoFilter;
 summary.addRow([]);summary.addRow(['Estimación operativa. No incluye cotizaciones previsionales, salud ni impuestos.']).font={italic:true,color:{argb:'FF5B6B77'}};
 return Buffer.from(await book.xlsx.writeBuffer());
}
