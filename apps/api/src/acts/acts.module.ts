import { Module } from '@nestjs/common';
import { AssetsModule } from '../assets/assets.module.js';
import { EquipmentRegistryClient } from '../equipment-registry/equipment-registry.client.js';
import { ActScanController } from './act-scan.controller.js';
import { ActScanService } from './act-scan.service.js';
import { ActsController } from './acts.controller.js';
import { ActsService } from './acts.service.js';

@Module({
  imports: [AssetsModule],
  controllers: [ActsController, ActScanController],
  providers: [
    ActsService,
    ActScanService,
    // Read-only registry access for `/v1/resolve` (ws-af2); the token
    // stays in this process, same one-shot client as the identity module.
    { provide: EquipmentRegistryClient, useFactory: () => EquipmentRegistryClient.fromEnv() },
  ],
  exports: [ActsService],
})
export class ActsModule {}
