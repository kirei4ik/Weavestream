import { Module } from '@nestjs/common';
import { EquipmentIdentityController } from './equipment-identity.controller.js';
import { EquipmentRegistryClient } from './equipment-registry.client.js';
import { EquipmentIdentityService } from './equipment-identity.service.js';

@Module({
  controllers: [EquipmentIdentityController],
  providers: [
    EquipmentIdentityService,
    { provide: EquipmentRegistryClient, useFactory: () => EquipmentRegistryClient.fromEnv() },
  ],
})
export class EquipmentIdentityModule {}
