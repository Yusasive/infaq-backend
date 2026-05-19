import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { JwtPayload } from '@infaq/types';
import { RedisService } from '../../../common/services/redis.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private readonly config: ConfigService,
    private readonly redis: RedisService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('JWT_SECRET'),
      passReqToCallback: false,
    });
  }

  async validate(payload: JwtPayload): Promise<JwtPayload> {
    if (!payload.jti) throw new UnauthorizedException('Invalid token');

    const blacklisted = await this.redis.isBlacklisted(payload.jti);
    if (blacklisted) throw new UnauthorizedException('Token has been revoked');

    // Reject tokens issued before the user's revocation fence (set on password
    // reset / change so stolen access tokens die immediately, not after 15 min).
    const fence = await this.redis.getUserRevocationFence(payload.sub);
    if (fence && payload.iat && payload.iat < fence) {
      throw new UnauthorizedException('Session has been invalidated. Please log in again.');
    }

    return payload;
  }
}
