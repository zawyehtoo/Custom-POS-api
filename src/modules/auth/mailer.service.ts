import { Injectable, Logger } from '@nestjs/common';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { config } from '../../config';

@Injectable()
export class MailerService {
  private readonly logger = new Logger('Mailer');
  private readonly ses =
    config.AWS_REGION && config.EMAIL_FROM ? new SESv2Client({ region: config.AWS_REGION }) : null;

  async send(to: string, subject: string, body: string): Promise<void> {
    if (!this.ses) {
      // Development: no email provider configured.
      this.logger.log(`Email to ${to}: ${subject}\n${body}`);
      return;
    }
    await this.ses.send(
      new SendEmailCommand({
        FromEmailAddress: config.EMAIL_FROM,
        Destination: { ToAddresses: [to] },
        Content: { Simple: { Subject: { Data: subject }, Body: { Text: { Data: body } } } },
      }),
    );
  }
}
