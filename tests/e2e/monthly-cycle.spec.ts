import { test, expect, type Page } from '@playwright/test';
const A='10000000-0000-4000-8000-000000000001',B='10000000-0000-4000-8000-000000000002';
async function login(page:Page,name:string){await page.goto('/login');await page.getByLabel('Correo electrónico').fill(`${name}@example.test`);await page.getByLabel('Contraseña',{exact:true}).fill('Fixture-Password-2026!');await page.getByRole('button',{name:'Iniciar sesión'}).click();}
test('worker sees home, month, salary explanation and confirms the month',{tag:'@contract'},async({page})=>{
 await page.setViewportSize({width:390,height:844});await login(page,'employeeA');await expect(page).toHaveURL(new RegExp(`/empresas/${A}$`));
 await expect(page.getByText('Jornada no iniciada')).toBeVisible();await expect(page.getByRole('button',{name:'Iniciar jornada'})).toBeVisible();
 await expect(page.getByText('Sueldo estimado')).toBeVisible();await page.screenshot({path:'screenshots/worker-home-mobile.png',fullPage:true});
 await page.goto(`/empresas/${A}/jornada`);await expect(page.getByRole('heading',{name:'Mi mes día a día'})).toBeVisible();await expect(page.getByText('No registrado').first()).toBeVisible();
 await page.screenshot({path:'screenshots/worker-attendance-mobile.png',fullPage:true});
 await page.goto(`/empresas/${A}/remuneracion`);await expect(page.getByText('TOTAL ESTIMADO',{exact:true})).toBeVisible();await page.getByText('Explícame este cálculo').click();await expect(page.getByText('Bonos: +$100.000')).toBeVisible();await expect(page.getByText(/Adelantos pagados: −\$150\.000/)).toBeVisible();
 await page.screenshot({path:'screenshots/worker-salary-mobile.png',fullPage:true});
 await page.goto(`/empresas/${A}/mi-mes`);await expect(page.getByText('1 solicitud(es) de horas extra pendientes')).toBeVisible();await page.getByRole('button',{name:'Confirmar mi mes'}).click();await expect(page.getByRole('status')).toContainText('Confirmaste tu mes');
 await page.screenshot({path:'screenshots/worker-month-mobile.png',fullPage:true});
 expect((await page.request.get(`/api/payroll-export?company=${A}&month=2026-12`)).status()).toBe(403);
});
test('administrator sees what to do, closing readiness, adds a bonus, exports and records attendance',{tag:'@contract'},async({page})=>{
 await login(page,'admin');await expect(page).toHaveURL(new RegExp(`/empresas/${A}$`));
 await expect(page.getByRole('heading',{name:'Qué necesitas hacer'})).toBeVisible();await expect(page.getByText('jornada(s) incompleta(s) este mes')).toBeVisible();
 await page.screenshot({path:'screenshots/admin-home-desktop.png',fullPage:true});
 await page.goto(`/empresas/${A}/remuneraciones`);await expect(page.getByText('CIERRE INTELIGENTE')).toBeVisible();await expect(page.getByText('solicitud(es) de horas extra sin aprobación')).toBeVisible();await expect(page.getByText('Entrada sin salida').first()).toBeVisible();
 const row=page.locator('details.employee-detail-row').filter({hasText:'Persona C'});await row.locator('summary.employee-row').click();await row.getByText('+ Agregar bono o descuento').click();
 await row.getByLabel('Monto (pesos enteros)').fill('25000');await row.getByLabel('Descripción').fill('Bono de turno ficticio');await row.getByLabel('Motivo del registro o cambio').fill('Prueba de cierre ficticia');await row.getByRole('button',{name:'Agregar concepto'}).click();await expect(row.getByRole('status')).toContainText('Concepto registrado');
 await page.screenshot({path:'screenshots/closing-desktop.png',fullPage:true});
 const month=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago',year:'numeric',month:'2-digit'}).format(new Date());
 const file=await page.request.get(`/api/payroll-export?company=${A}&month=${month}`);expect(file.status()).toBe(200);expect(file.headers()['content-type']).toContain('spreadsheetml');expect((await file.body()).subarray(0,2).toString()).toBe('PK');
 expect((await page.request.get(`/api/payroll-export?company=${B}&month=${month}`)).status()).toBe(403);
 await page.goto(`/empresas/${A}/asistencia`);await page.getByText('+ Agregar asistencia').click();const form=page.locator('details.primary-details');
 await form.getByLabel('Trabajador').selectOption({label:'Persona C'});await form.getByLabel('Fecha').fill(`${month}-09`);await form.getByLabel('Entrada',{exact:true}).fill('08:00');await form.getByLabel('Salida',{exact:true}).fill('17:30');await form.getByLabel('Motivo del registro o cambio').fill('Olvidó marcar, confirmado por supervisor');await form.getByRole('button',{name:'Agregar asistencia'}).click();await expect(form.getByRole('status')).toContainText('Asistencia agregada');
 const open=page.locator('.item-list li').filter({hasText:'Persona C'}).first();await open.locator('summary',{hasText:'Registrar salida'}).click();await open.getByLabel('Fecha de salida').fill(`${month}-17`);await open.getByLabel('Hora de salida').fill('18:00');await open.getByLabel('Motivo del registro o cambio').fill('Olvidó marcar la salida');await open.getByRole('button',{name:'Registrar salida'}).click();await expect(page.getByText('No hay jornadas abiertas.')).toBeVisible();
 await page.screenshot({path:'screenshots/admin-attendance-desktop.png',fullPage:true});
});
