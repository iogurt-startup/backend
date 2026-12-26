import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { prisma } from '@config/prisma'
import { ResendMailProvider } from '../../../src/modules/auth/infra/providers/ResendMailProvider'
import { TestApp } from '../../utils/app-builder'

let app: TestApp
let clinic: { id: string; code: string }
let mail: ReturnType<typeof vi.spyOn<ResendMailProvider, 'sendMail'>>
const clinicsToClean = new Set<string>()

beforeEach(async () => {
  const code = 'TUTOR-' + randomUUID().slice(0, 6).toUpperCase()
  clinic = await prisma.clinic.create({ data: { code, name: 'Clínica de teste' } })
  clinicsToClean.add(clinic.id)
  await prisma.user.create({
    data: { email: code + '@clinic.example', name: 'Dono', passwordHash: 'test', clinicId: clinic.id, role: 'OWNER' },
  })
  mail = vi.spyOn(ResendMailProvider.prototype, 'sendMail').mockResolvedValue(true)
  app = await TestApp.build()
})

afterEach(async () => {
  await app?.close()
  vi.restoreAllMocks()
})

afterAll(async () => {
  const scope = { clinicId: { in: Array.from(clinicsToClean) } }
  await prisma.patient.deleteMany({ where: scope })
  await prisma.tutor.deleteMany({ where: scope })
  await prisma.user.deleteMany({ where: scope })
  await prisma.clinic.deleteMany({ where: { id: scope.clinicId } })
  await prisma.$disconnect()
})

async function seedTutor(email: string, cpf = '52998224725') {
  return prisma.tutor.create({
    data: { email, cpf, fullName: 'Tutor de teste', phone: '11999990002', clinicId: clinic.id },
  })
}

function requestAccess(email: string, clinicCode = clinic.code) {
  return app.inject({ method: 'POST', url: '/auth/register/tutor', payload: { email, clinicCode } })
}

it('confirma o e-mail antes do login e exibe apenas pets do tutor vinculado', async () => {
  const email = `tutor-${clinic.code.toLowerCase()}@example.com`
  const tutor = await seedTutor(email.toUpperCase())
  const otherTutor = await seedTutor('outro@example.com', '07036912086')
  for (const [name, tutorId] of [['Luna', tutor.id], ['Bento', otherTutor.id]]) {
    await prisma.patient.create({ data: { name, tutorId, species: 'Felino', clinicId: clinic.id } })
  }

  const pending = await requestAccess(email, clinic.code.toLowerCase())
  expect(pending.statusCode).toBe(202)
  expect(pending.body).toBe('')
  expect(mail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: email }))
  const storedTutor = await prisma.tutor.findUniqueOrThrow({ where: { id: tutor.id }, include: { user: true } })
  expect(storedTutor.user?.role).toBe('TUTOR')

  const newPassword = 'AcessoTutor@123'
  const login = () => app.inject({ method: 'POST', url: '/auth/login', payload: { email, password: newPassword } })
  expect((await login()).statusCode).toBe(401)

  const html = mail.mock.calls[0][0].html as string
  const token = html.match(/primeiro-acesso\?token=([^" <]+)/)?.[1]
  expect(typeof token).toBe('string')
  const finish = () => app.inject({ method: 'POST', url: '/auth/set-password', payload: { token, newPassword } })
  expect((await finish()).statusCode).toBe(204)
  expect((await finish()).statusCode).toBe(400)
  const loggedIn = await login()
  expect(loggedIn.statusCode).toBe(200)
  const { accessToken } = loggedIn.json<{ accessToken: string }>()
  const dashboard = await app.inject({
    method: 'GET', url: '/portal/dashboard', headers: { authorization: `Bearer ${accessToken}` },
  })
  expect(dashboard.statusCode).toBe(200)
  expect(dashboard.json().pets.map((pet: { name: string }) => pet.name)).toEqual(['Luna'])

  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
    sub: 'google-tutor-ficticio', email, email_verified: true,
  }))
  const google = await app.inject({
    method: 'POST', url: '/auth/google', payload: { accessToken: 'simulado' },
  })
  expect(google.statusCode).toBe(403)

  expect((await requestAccess(email)).statusCode).toBe(202)
  expect(mail).toHaveBeenCalledTimes(1)
})

it('não revela nem vincula um tutor sem a combinação correta de clínica e e-mail', async () => {
  const tutor = await seedTutor('sem-acesso@example.com')
  for (const result of [await requestAccess(tutor.email!, 'SIGLA-ERRADA'), await requestAccess('desconhecido@example.com')]) {
    expect(result.statusCode).toBe(202)
    expect(result.body).toBe('')
  }
  expect((await prisma.tutor.findUniqueOrThrow({ where: { id: tutor.id } })).userId).toBeNull()
  expect(mail).not.toHaveBeenCalled()
})

it('cria um único vínculo e convite quando dois cadastros chegam juntos', async () => {
  const email = `concorrente-${clinic.code.toLowerCase()}@example.com`
  const tutor = await seedTutor(email)
  const results = await Promise.all([requestAccess(email), requestAccess(email)])
  expect(results.map((res) => res.statusCode)).toEqual([202, 202])
  const linked = await prisma.tutor.findUniqueOrThrow({ where: { id: tutor.id } })
  expect(typeof linked.userId).toBe('string')
  expect(await prisma.user.count({ where: { email, role: 'TUTOR' } })).toBe(1)
  expect(mail).toHaveBeenCalledTimes(1)
})
