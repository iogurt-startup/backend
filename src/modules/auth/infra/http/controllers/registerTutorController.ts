import type { FastifyRequest, FastifyReply } from 'fastify'
import { z } from 'zod'
import { makeSendFirstAccessInviteUseCase } from '../../../useCases/factories/makeSendFirstAccessInviteUseCase'
import { RegisterTutorUseCase } from '../../../useCases/registerTutorUseCase'
import { ResendMailProvider } from '../../providers/ResendMailProvider'

export const registerTutorBodySchema = z.object({
  email: z.string().trim().max(254).email('E-mail inválido'),
  clinicCode: z.string().trim().min(3, 'Informe a sigla da clínica').max(20, 'Sigla da clínica inválida'),
})

export async function registerTutorController(request: FastifyRequest, reply: FastifyReply) {
  const body = registerTutorBodySchema.parse(request.body)
  new ResendMailProvider(request.log).assertConfigured()
  const useCase = new RegisterTutorUseCase(makeSendFirstAccessInviteUseCase(request.log))
  await useCase.execute(body)
  // A mesma resposta para e-mail desconhecido, já ativado ou apto a receber o convite.
  return reply.status(202).send()
}
