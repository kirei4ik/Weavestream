import { Module } from '@nestjs/common';
import { AssetsModule } from '../assets/assets.module.js';
import { ActsController } from './acts.controller.js';
import { ActsService } from './acts.service.js';

@Module({
  imports: [AssetsModule],
  controllers: [ActsController],
  providers: [ActsService],
  exports: [ActsService],
})
export class ActsModule {}
