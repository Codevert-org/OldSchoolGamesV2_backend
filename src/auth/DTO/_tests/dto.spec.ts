import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { GetStatsDto } from '../../../users/DTO/getStats.dto';
import { UpdateMeDTO } from '../../../users/DTO/updateMe.dto';
import { LoginDTO } from '../login.dto';
import { RegisterDTO } from '../register.dto';

// Same options as the global ValidationPipe
const invalidProperties = async (dto: new () => object, data: object) =>
  (
    await validate(plainToInstance(dto, data), {
      whitelist: true,
      forbidNonWhitelisted: true,
    })
  ).map((error) => error.property);

const register = {
  pseudo: 'JohnDoe',
  email: 'john@example.org',
  password: 'Password123!',
  passwordConfirm: 'Password123!',
};

describe('request DTOs', () => {
  it.each([
    { name: 'a registration', dto: RegisterDTO, data: register },
    {
      name: 'a login',
      dto: LoginDTO,
      data: { email: 'john@example.org', password: 'x' },
    },
    { name: 'an empty profile update', dto: UpdateMeDTO, data: {} },
    { name: 'a stats period', dto: GetStatsDto, data: { period: 'week' } },
  ])('should accept $name', async ({ dto, data }) => {
    expect(await invalidProperties(dto, data)).toEqual([]);
  });

  it.each([
    { property: 'pseudo', value: 'J' },
    { property: 'email', value: 'john' },
    { property: 'password', value: 'password' },
    { property: 'passwordConfirm', value: '' },
    // The server chooses the avatar name, never the client
    { property: 'avatarUrl', value: 'other.png' },
  ])(
    'should reject a registration with $property "$value"',
    async ({ property, value }) => {
      const data = { ...register, [property]: value };
      expect(await invalidProperties(RegisterDTO, data)).toEqual([property]);
    },
  );

  it('should reject an unknown stats period', async () => {
    expect(await invalidProperties(GetStatsDto, { period: 'day' })).toEqual([
      'period',
    ]);
  });
});
