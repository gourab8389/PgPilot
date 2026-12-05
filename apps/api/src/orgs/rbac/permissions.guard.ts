import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiExtension,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiParam,
} from '@nestjs/swagger';
import { Permission, roleHasPermission } from '@pg-pilot/types';
import type { Request } from 'express';
import { ACCESS_COOKIE_AUTH, BEARER_AUTH } from '../../auth/swagger-auth';
import { ORG_NOT_FOUND_MESSAGE, OrgContextGuard } from './org-context.guard';

export const REQUIRED_PERMISSION_KEY = 'requiredPermission';
/** Metadata key used by @nestjs/swagger's @ApiOperation (DECORATORS.API_OPERATION). */
const SWAGGER_OPERATION_KEY = 'swagger/apiOperation';

/** Prepends "Requires permission: `x`" to the operation description set by @ApiOperation. */
const DocumentPermission =
  (permission: Permission): MethodDecorator =>
  (_target, _key, descriptor) => {
    const operation = (Reflect.getMetadata(SWAGGER_OPERATION_KEY, descriptor.value as object) ??
      {}) as { description?: string };
    const note = `Requires permission: \`${permission}\``;
    Reflect.defineMetadata(
      SWAGGER_OPERATION_KEY,
      {
        ...operation,
        description: operation.description ? `${note}\n\n${operation.description}` : note,
      },
      descriptor.value as object,
    );
    return descriptor;
  };

/**
 * Declares the permission an org-scoped route needs and documents it in OpenAPI (description
 * prefix plus `x-required-permission`). Place it ABOVE @ApiOperation: decorators apply bottom-up,
 * so it then extends the description @ApiOperation set instead of being overwritten by it.
 */
export const RequirePermission = (permission: Permission) =>
  applyDecorators(
    SetMetadata(REQUIRED_PERMISSION_KEY, permission),
    DocumentPermission(permission),
    ApiExtension('x-required-permission', permission),
    ApiForbiddenResponse({ description: `Caller's role lacks \`${permission}\`` }),
  );

/**
 * Checks the caller's role (from OrgContextGuard) against @RequirePermission.
 * Deny by default: an org-scoped route without @RequirePermission is always rejected.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  private readonly logger = new Logger(PermissionsGuard.name);

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const permission = this.reflector.getAllAndOverride<Permission | undefined>(
      REQUIRED_PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!permission) {
      this.logger.error(
        `${context.getClass().name}.${context.getHandler().name} is org-scoped but has no @RequirePermission`,
      );
      throw new ForbiddenException('Access denied');
    }

    const org = context.switchToHttp().getRequest<Request>().orgContext;
    if (!org) throw new NotFoundException(ORG_NOT_FOUND_MESSAGE);
    if (!roleHasPermission(org.role, permission)) {
      throw new ForbiddenException(`Missing permission: ${permission}`);
    }
    return true;
  }
}

/**
 * Marks a controller as organization-scoped (routes under /orgs/:orgId): resolves the
 * organization and membership, then enforces @RequirePermission on every handler.
 */
export const OrgScoped = () =>
  applyDecorators(
    UseGuards(OrgContextGuard, PermissionsGuard),
    ApiParam({ name: 'orgId', description: 'Organization id (UUID) or slug' }),
    ApiCookieAuth(ACCESS_COOKIE_AUTH),
    ApiBearerAuth(BEARER_AUTH),
    ApiNotFoundResponse({
      description: 'Organization not found, deleted, or caller is not a member',
    }),
  );
