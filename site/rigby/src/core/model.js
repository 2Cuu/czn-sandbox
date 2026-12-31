// SPDX-License-Identifier: MIT OR Apache-2.0
// Runtime skeleton data model populated from binary SCSP files (see vm/scsp.mjs).
// Bones, slots and constraints reference each other by array index.

import { identityTransform } from './math.js?v=0.5.1';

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
    /** Extra constraints (transform, path) and unknown fields. */
    this.extra = {};
  }

  findSkin(name) {
    const skins = this.skins;
    for (let i = 0; i < skins.length; i++) if (skins[i].name === name) return skins[i];
    return undefined;
  }

  /** Attachments a skin defines for a slot (the default skin when `skinName` is null). */
  skinAttachments(slot, skinName) {
    if (skinName === null || skinName === undefined || skinName === 'default') return this.slots[slot]?.attachments ?? [];
    const sk = this.findSkin(skinName);
    if (!sk) return [];
    const ss = sk.slots;
    for (let i = 0; i < ss.length; i++) if (ss[i].slot === slot) return ss[i].attachments;
    return [];
  }

  /** Resolves an attachment by slot and name: active skin first, then the default skin. */
  attachment(slot, name, skinName = this.skin) {
    if (name === null || name === undefined) return undefined;
    if (skinName) {
      const sa = this.skinAttachments(slot, skinName);
      for (let i = 0; i < sa.length; i++) if (sa[i].name === name) return sa[i];
    }
    const atts = this.slots[slot]?.attachments;
    if (!atts) return undefined;
    for (let i = 0; i < atts.length; i++) if (atts[i].name === name) return atts[i];
    return undefined;
  }

  /** The mesh that holds geometry for `att` (itself, or the parent of a linked mesh). */
  meshSource(slot, att) {
    if (att.type !== 'linkedmesh') return att;
    const sa = this.skinAttachments(slot, att.skin);
    let parent;
    for (let i = 0; i < sa.length; i++) if (sa[i].name === att.parent) { parent = sa[i]; break; }
    if (!parent) parent = this.attachment(slot, att.parent);
    return parent && parent.type === 'mesh' ? parent : null;
  }
}
