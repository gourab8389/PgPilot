import { Controller, Get, Param, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../auth/decorators/public.decorator';
import { BackupsService } from './backups.service';
import { TokenParamDto } from './dto/backups.dto';

/**
 * Where a signed download link points. The token is the credential (5 minutes, issued only
 * after a permission check and an audit entry), so no cookie is needed and a plain browser
 * navigation can download the file.
 */
@ApiTags('backups')
@Controller('downloads')
export class DownloadsController {
  constructor(private readonly backups: BackupsService) {}

  @Public()
  @Get(':token')
  @ApiOperation({ summary: 'Download a decrypted backup or export with a signed link' })
  download(@Param() params: TokenParamDto, @Res() res: Response): Promise<void> {
    return this.backups.stream(params.token, res);
  }
}
