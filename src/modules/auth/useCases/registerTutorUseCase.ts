import { randomBytes } from 'node:crypto'
import { Prisma } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { prisma } from '../../../config/prisma'
import type { SendFirstAccessInviteUseCase } from './sendFirstAccessInviteUseCase'

interface RegisterTutorInput {
  email: string
  clinicCode: string
}

class TutorLinkChangedError extends Error {}

export class RegisterTutorUseCase {
  constructor(private readonly sendInvite: SendFirstAccessInviteUseCase) {}

  async execute(input: RegisterTutorInput): Promise<void> {
    const email = input.email.trim().toLowerCase()
    const clinicCode = input.clinicCode.trim().toUpperCase()
    const [tutor, duplicate] = await prisma.tutor.findMany({
      where: { clinic: { code: clinicCode, users: { some: { role: 'OWNER' } } }, email: { equals: email, mode: 'insensitive' }, deletedAt: null },
      select: {
        id: true,
        fullName: true,
        clinicId: true,
        clinic: { select: { name: true } },
        user: { select: { id: true, email: true, role: true, clinicId: true } },
      },
      take: 2,
    })

    if (!tutor || duplicate) return

    let userId: string
    if (tutor.user) {
      if (tutor.user.email !== email || tutor.user.role !== 'TUTOR' || tutor.user.clinicId !== tutor.clinicId) return
      userId = tutor.user.id

      // Um convite já consumido indica que a conta deve usar o login ou a recuperação de senha.
      // O intervalo também evita invalidar o e-mail recém-enviado em um clique duplo.
      const previousToken = await prisma.passwordToken.findFirst({
        where: {
          userId,
          OR: [
            { usedAt: { not: null } },
            { type: 'FIRST_ACCESS', createdAt: { gt: new Date(Date.now() - 60_000) } },
          ],
        },
        select: { id: true },
      })
      if (previousToken) return
    } else {
      const passwordHash = await bcrypt.hash(randomBytes(32).toString('hex'), 8)
      try {
        userId = await prisma.$transaction(async (tx) => {
          const user = await tx.user.create({
            data: { email, passwordHash, name: tutor.fullName, role: 'TUTOR', clinicId: tutor.clinicId },
            select: { id: true },
          })
          const { count } = await tx.tutor.updateMany({
            where: {
              id: tutor.id,
              clinicId: tutor.clinicId,
              userId: null,
              deletedAt: null,
              email: { equals: email, mode: 'insensitive' },
            },
            data: { userId: user.id },
          })
          if (count !== 1) throw new TutorLinkChangedError()
          return user.id
        })
      } catch (error) {
        // A equipe ou outra requisição pode ter criado a conta enquanto este formulário era enviado.
        if (error instanceof TutorLinkChangedError) return
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return
        throw error
      }
    }

    await this.sendInvite.execute({ userId, clinicName: tutor.clinic.name })
  }
}
