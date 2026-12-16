// SPDX-License-Identifier: MIT OR Apache-2.0
// Runtime skeleton data model populated from binary SCSP files (see vm/scsp.mjs).
// Bones, slots and constraints reference each other by array index.

import { identityTransform } from './math.js?v=0.2.7';

/** How a bone inherits its parent's transform. */
export const INHERIT_MODES = ['normal', 'onlyTranslation', 'noRotationOrReflection', 'noScale', 'noScaleOrReflection'];
export const BLEND_MODES = ['normal', 'additive', 'multiply', 'screen'];
export const ATTACHMENT_TYPES = ['region', 'mesh', 'linkedmesh', 'boundingbox', 'path', 'point', 'clipping'];

export function makeBone(name, parent, setup, length) {
  return { name, parent, length, setup, inherit: 'normal', skinRequired: false, color: null };
}

/** Number of vertices of a mesh-like attachment. */
export function vertexCount(att) {
  if (att.weights) return att.weights.length;
  if (att.type === 'mesh') return att.uvs.length / 2;
  return att.vertexCount ?? (att.vertices?.length ?? 0) / 2;
}

/** A complete rig: bones, slots with their attachments, skins, constraints, events and animations. */
export class Skeleton {
  constructor() {
    this.name = 'untitled';
    /** Bones ordered so that every parent comes before its children. Bone 0 is the root. */
    this.bones = [makeBone('root', null, identityTransform(), 0)];
    /** Slots in draw order (first is drawn at the back). Their `attachments` are the default skin. */
    this.slots = [];
    /** Additional skins: { name, slots: [{ slot, attachments }], bones, ik, color, extra }. */
    this.skins = [];
    /** Active skin name (null = default skin only). */
    this.skin = null;
    /** IK constraints: { name, order, skinRequired, bones, target, mix, softness, bendPositive, compress, stretch, uniform }. */
    this.ik = [];
    /** Event definitions: { name, int, float, string, audio, volume, balance }. */
    this.events = [];
    /** @type {import('./animation.js').Animation[]} */
    this.animations = [];
    /** Skeleton header (hash, version, bounds, fps). */
    this.header = null;
    /** Extra constraints (transform, path, physics, slider) and unknown fields. */
    this.extra = {};
  }

  boneIndex(name) {
    const i = this.bones.findIndex((b) => b.name === name);
    return i < 0 ? null : i;
  }

  slotIndex(name) {
    const i = this.slots.findIndex((s) => s.name === name);
    return i < 0 ? null : i;
  }

  animation(name) {
    return this.animations.find((a) => a.name === name);
  }

  findSkin(name) {
    return this.skins.find((s) => s.name === name);
  }

  /** Attachments a skin defines for a slot (the default skin when `skinName` is null). */
  skinAttachments(slot, skinName) {
    if (skinName === null || skinName === undefined || skinName === 'default') return this.slots[slot]?.attachments ?? [];
    return this.findSkin(skinName)?.slots.find((e) => e.slot === slot)?.attachments ?? [];
  }

  /** Resolves an attachment by slot and name: active skin first, then the default skin. */
  attachment(slot, name, skinName = this.skin) {
    if (name === null || name === undefined) return undefined;
    if (skinName) {
      const found = this.skinAttachments(slot, skinName).find((a) => a.name === name);
      if (found) return found;
    }
    return this.slots[slot]?.attachments.find((a) => a.name === name);
  }

  /** The mesh that holds geometry for `att` (itself, or the parent of a linked mesh). */
  meshSource(slot, att) {
    if (att.type !== 'linkedmesh') return att;
    const parent = this.skinAttachments(slot, att.skin).find((a) => a.name === att.parent) ?? this.attachment(slot, att.parent);
    return parent && parent.type === 'mesh' ? parent : null;
  }
}
