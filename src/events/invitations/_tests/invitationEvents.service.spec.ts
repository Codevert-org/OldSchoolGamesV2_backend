import { Test } from '@nestjs/testing';
import { InvitationEventService } from '../invitationEvents.service';
import { IInvitationEvent } from '../../Interfaces/IInvitationEvent';
import { GameEventService } from '../../Games/gamesEvents.service';
import { UsersService } from '../../../users/users.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { mockServer, mockSocket } from '../../_tests/socket.mock';

jest.mock('../../../prisma/prisma.service', () => ({
  PrismaService: jest.fn(),
}));

const INVALID_EVENT = {
  eventType: 'error',
  error: 'Bad Request',
  message: "Événement d'invitation invalide",
  code: 400,
};
const USER_NOT_FOUND = {
  eventType: 'error',
  error: 'Bad Request',
  message: 'Utilisateur introuvable',
  code: 400,
};

describe('InvitationEventService', () => {
  const invitation = {
    create: jest.fn(),
    delete: jest.fn(),
    findFirst: jest.fn(),
    findUnique: jest.fn(),
  };
  const getOne = jest.fn();
  const handleGameCreation = jest.fn();
  // Alice (1) invites Bob (2)
  const pending = { id: 5, fromId: 1, toId: 2, game: 'morpion' };

  let service: InvitationEventService;
  let alice: ReturnType<typeof mockSocket>;
  let bob: ReturnType<typeof mockSocket>;
  let server: ReturnType<typeof mockServer>['server'];

  beforeEach(async () => {
    jest.resetAllMocks();
    getOne.mockResolvedValue({ id: 1 });
    invitation.findFirst.mockResolvedValue(null);
    alice = mockSocket({ id: 1, pseudo: 'Alice' });
    bob = mockSocket({ id: 2, pseudo: 'Bob' });
    ({ server } = mockServer([alice, bob]));
    const module = await Test.createTestingModule({
      providers: [
        InvitationEventService,
        { provide: PrismaService, useValue: { invitation } },
        { provide: UsersService, useValue: { getOne } },
        { provide: GameEventService, useValue: { handleGameCreation } },
      ],
    }).compile();
    service = module.get(InvitationEventService);
  });

  const expectNoWrite = () => {
    expect(invitation.create).not.toHaveBeenCalled();
    expect(invitation.delete).not.toHaveBeenCalled();
  };

  it('should reject an unknown event type', async () => {
    const data = { eventType: 'poke' } as unknown as IInvitationEvent;
    await service.handleInvitation(alice, data, server);
    await service.buildInvitation(bob, data, server);

    expect(alice.emit).toHaveBeenCalledWith('invitation', INVALID_EVENT);
    expect(bob.emit).toHaveBeenCalledWith('invitation', INVALID_EVENT);
    expectNoWrite();
  });

  describe('sent', () => {
    const sent = { eventType: 'sent', toId: 2, game: 'morpion' } as const;

    it('should create the invitation and notify both players', async () => {
      invitation.create.mockResolvedValue(pending);
      await service.handleInvitation(alice, sent, server);

      expect(invitation.create).toHaveBeenCalledWith({
        data: { fromId: 1, toId: 2, game: 'morpion' },
      });
      expect(alice.emit).toHaveBeenCalledWith('invitation', {
        eventType: 'created',
        toId: 2,
        invitationId: 5,
      });
      expect(bob.emit).toHaveBeenCalledWith('invitation', {
        eventType: 'received',
        fromId: 1,
        invitationId: 5,
        game: 'morpion',
      });
    });

    it('should create the invitation of an offline player', async () => {
      invitation.create.mockResolvedValue(pending);
      await service.handleInvitation(alice, sent, mockServer([alice]).server);

      expect(invitation.create).toHaveBeenCalledTimes(1);
      expect(bob.emit).not.toHaveBeenCalled();
    });

    it.each([
      { name: 'without recipient', data: { ...sent, toId: undefined } },
      { name: 'to oneself', data: { ...sent, toId: 1 } },
      { name: 'without game', data: { ...sent, game: undefined } },
    ])('should reject an invitation $name', async ({ data }) => {
      await service.handleInvitation(alice, data, server);
      expect(alice.emit).toHaveBeenCalledWith('invitation', INVALID_EVENT);
      expectNoWrite();
    });

    it('should reject an unknown recipient', async () => {
      getOne.mockRejectedValue(new Error('not found'));
      await service.handleInvitation(alice, sent, server);
      expect(alice.emit).toHaveBeenCalledWith('invitation', USER_NOT_FOUND);
      expectNoWrite();
    });

    it('should reject a second invitation to the same player', async () => {
      invitation.findFirst.mockResolvedValueOnce(pending);
      await service.handleInvitation(alice, sent, server);
      expect(alice.emit).toHaveBeenCalledWith('invitation', {
        eventType: 'error',
        error: 'conflict',
        message: 'Une invitation a déjà été envoyée',
        invitationId: 5,
      });
      expectNoWrite();
    });

    it('should reject an invitation to a player who already sent one', async () => {
      invitation.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ ...pending, id: 6 });
      await service.handleInvitation(alice, sent, server);
      expect(alice.emit).toHaveBeenCalledWith('invitation', {
        eventType: 'error',
        error: 'conflict',
        message: 'Une invitation a déjà été reçue',
        invitationId: 6,
      });
      expectNoWrite();
    });
  });

  describe('accepted', () => {
    const accepted = { eventType: 'accepted', invitationId: 5 } as const;

    beforeEach(() => {
      invitation.findUnique.mockResolvedValue(pending);
      invitation.delete.mockResolvedValue(pending);
    });

    it('should check the very invitation being accepted', async () => {
      const eve = mockSocket({ id: 3, pseudo: 'Eve' });
      await service.handleInvitation(eve, accepted, server);

      expect(invitation.findUnique).toHaveBeenCalledWith({ where: { id: 5 } });
      expect(eve.emit).toHaveBeenCalledWith('invitation', INVALID_EVENT);
      expect(eve.join).not.toHaveBeenCalled();
      expectNoWrite();
    });

    it('should put both players in the room and start the game', async () => {
      await service.handleInvitation(bob, accepted, server);

      expect(invitation.delete).toHaveBeenCalledWith({ where: { id: 5 } });
      expect(bob.join).toHaveBeenCalledWith('morpion_5');
      expect(alice.join).toHaveBeenCalledWith('morpion_5');
      expect(handleGameCreation).toHaveBeenCalledWith(server, 'morpion', 5);
      const event = { eventType: 'accepted', invitationId: 5, game: 'morpion' };
      expect(bob.emit).toHaveBeenCalledWith('invitation', event);
      expect(alice.emit).toHaveBeenCalledWith('invitation', event);
    });

    it('should reject an event without invitation id', async () => {
      await service.handleInvitation(bob, { eventType: 'accepted' }, server);
      expect(bob.emit).toHaveBeenCalledWith('invitation', INVALID_EVENT);
      expectNoWrite();
    });

    it('should reject an unknown invitation', async () => {
      invitation.findUnique.mockResolvedValue(null);
      await service.handleInvitation(bob, accepted, server);
      expect(bob.emit).toHaveBeenCalledWith('invitation', INVALID_EVENT);
      expectNoWrite();
    });

    it('should prevent the sender from accepting their own invitation', async () => {
      await service.handleInvitation(alice, accepted, server);
      expect(alice.emit).toHaveBeenCalledWith('invitation', INVALID_EVENT);
      expectNoWrite();
    });

    it('should reject the invitation of a deleted user', async () => {
      getOne.mockRejectedValueOnce(new Error('not found'));
      await service.handleInvitation(bob, accepted, server);
      expect(bob.emit).toHaveBeenCalledWith('invitation', USER_NOT_FOUND);
      expectNoWrite();
    });

    it('should keep the invitation when the sender is offline', async () => {
      await service.handleInvitation(bob, accepted, mockServer([bob]).server);
      expect(bob.emit).toHaveBeenCalledWith('invitation', {
        eventType: 'error',
        message: "L'expéditeur de l'invitation n'est plus connecté",
        invitationId: 5,
      });
      expectNoWrite();
    });

    it('should not start a game when the invitation is not deleted', async () => {
      invitation.delete.mockResolvedValue(null);
      await service.handleInvitation(bob, accepted, server);
      expect(bob.emit).toHaveBeenCalledWith('invitation', {
        eventType: 'error',
        message: "L'acceptation de l'invitation a échoué",
        invitationId: 5,
      });
      expect(handleGameCreation).not.toHaveBeenCalled();
    });

    it('should tell both players when the game cannot be created', async () => {
      handleGameCreation.mockRejectedValue(new Error('unknown game'));
      await service.handleInvitation(bob, accepted, server);
      const error = {
        eventType: 'error',
        message: 'La création de la partie a échoué',
        invitationId: 5,
      };
      expect(bob.emit.mock.calls).toEqual([['invitation', error]]);
      expect(alice.emit.mock.calls).toEqual([['invitation', error]]);
    });
  });

  describe('canceled', () => {
    const canceled = { eventType: 'canceled', invitationId: 5 } as const;

    beforeEach(() => {
      invitation.findUnique.mockResolvedValue(pending);
      invitation.delete.mockResolvedValue(pending);
    });

    it.each(['sender', 'recipient'])(
      'should let the %s cancel and notify the other player',
      async (role) => {
        const [client, other] = role === 'sender' ? [alice, bob] : [bob, alice];
        await service.handleInvitation(client, canceled, server);

        expect(invitation.delete).toHaveBeenCalledWith({ where: { id: 5 } });
        const event = { eventType: 'canceled', invitationId: 5 };
        expect(client.emit.mock.calls).toEqual([['invitation', event]]);
        expect(other.emit.mock.calls).toEqual([['invitation', event]]);
      },
    );

    it('should cancel when the other player is offline', async () => {
      await service.handleInvitation(
        alice,
        canceled,
        mockServer([alice]).server,
      );
      expect(invitation.delete).toHaveBeenCalledTimes(1);
      expect(bob.emit).not.toHaveBeenCalled();
    });

    it('should reject an event without invitation id', async () => {
      await service.handleInvitation(alice, { eventType: 'canceled' }, server);
      expect(alice.emit).toHaveBeenCalledWith('invitation', INVALID_EVENT);
      expectNoWrite();
    });

    it('should reject an unknown invitation', async () => {
      invitation.findUnique.mockResolvedValue(null);
      await service.handleInvitation(alice, canceled, server);
      expect(alice.emit).toHaveBeenCalledWith('invitation', INVALID_EVENT);
      expectNoWrite();
    });

    it("should reject someone else's invitation", async () => {
      const eve = mockSocket({ id: 3, pseudo: 'Eve' });
      await service.handleInvitation(eve, canceled, server);
      expect(eve.emit).toHaveBeenCalledWith('invitation', INVALID_EVENT);
      expectNoWrite();
    });
  });
});
