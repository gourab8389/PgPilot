import { ArgumentsHost, Catch, HttpException, InternalServerErrorException } from '@nestjs/common';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter';

/** Metadata driver errors can contain SQL/defaults or saved filter values. Keep them out of logs. */
@Catch()
export class TablesExceptionFilter extends AllExceptionsFilter {
  override catch(exception: unknown, host: ArgumentsHost): void {
    super.catch(
      exception instanceof HttpException
        ? exception
        : new InternalServerErrorException('The table operation failed'),
      host,
    );
  }
}
