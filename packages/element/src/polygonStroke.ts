import { curveCatmullRomCubicApproxPoints, pointFrom } from "@excalidraw/math";

import type { LocalPoint } from "@excalidraw/math";

import type { Op, Drawable } from "roughjs/bin/core";

import type { PolygonStrokeSource } from "./polygonContours";

const vertexKey = (x: number, y: number) =>
  `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;

const getEndpoint = (op: Op) =>
  pointFrom<LocalPoint>(
    op.data[op.data.length - 2],
    op.data[op.data.length - 1],
  );

// RoughJS assigns offsets in traversal order. Reuse the old offsets and curve
// controls for surviving edges when stitching the new contours.
export const restorePolygonStroke = (
  source: PolygonStrokeSource,
  original: Drawable,
  rings: LocalPoint[][],
  drawings: Drawable[],
  rounded: boolean,
) => {
  const [dx, dy] = source.offset;
  const last = source.points.length - 1;
  const indices = new Map<string, number>();
  source.points.slice(0, -1).forEach(([x, y], index) => {
    const key = vertexKey(x + dx, y + dy);
    if (!indices.has(key)) {
      indices.set(key, index);
    }
  });
  const translate = (op: Op) => ({
    op: op.op,
    data: op.data.map((value, index) => value + (index % 2 ? dy : dx)),
  });

  return drawings.map((drawing, ringIndex) => {
    const ring = rings[ringIndex];
    const vertices = ring.map(([x, y]) => indices.get(vertexKey(x, y)) ?? -1);
    if (vertices.at(-1) === 0 && vertices.at(-2) === last - 1) {
      vertices[vertices.length - 1] = last;
    }

    const originalEdge = (i: number) =>
      vertices[i] >= 0 && vertices[i + 1] === vertices[i] + 1;

    const restoreCurve = (ops: Op[], reference: Op[]) => {
      if (
        ops.length !== ring.length ||
        reference.length !== source.points.length
      ) {
        return ops;
      }
      const points = ops.map((op, i) => {
        const oldOp = reference[vertices[i]];
        return getEndpoint(oldOp ? translate(oldOp) : op);
      });
      const cubics = curveCatmullRomCubicApproxPoints(points)!;
      return [
        { op: "move" as const, data: [...points[0]] },
        ...cubics.map((cubic, i) => {
          const old = vertices[i];
          const samePrevious =
            i === 0 ? old === 0 : vertices[i - 1] === Math.max(0, old - 1);
          const sameNext =
            i + 2 === ring.length
              ? old + 1 === last
              : vertices[i + 2] === Math.min(last, old + 2);
          return originalEdge(i) && samePrevious && sameNext
            ? translate(reference[old + 1])
            : { op: "bcurveTo" as const, data: cubic.slice(1).flat() };
        }),
      ];
    };

    return {
      ...drawing,
      sets: drawing.sets.map((set) => {
        const reference = original.sets.find(
          (candidate) => candidate.type === set.type,
        )?.ops;
        if (!reference?.length) {
          return set;
        }

        if (rounded) {
          const passes = set.ops.length / ring.length;
          if (
            !Number.isInteger(passes) ||
            reference.length !== passes * source.points.length
          ) {
            return set;
          }
          const ops = Array.from({ length: passes }, (_, pass) =>
            restoreCurve(
              set.ops.slice(pass * ring.length, (pass + 1) * ring.length),
              reference.slice(
                pass * source.points.length,
                (pass + 1) * source.points.length,
              ),
            ),
          ).flat();
          return { ...set, ops };
        }

        if (set.type === "fillPath") {
          return {
            ...set,
            ops: set.ops.map((op, i) => {
              const oldOp = reference[vertices[i]];
              return oldOp ? { ...translate(oldOp), op: op.op } : op;
            }),
          };
        }

        const stride = drawing.options.disableMultiStroke ? 2 : 4;
        const ops = set.ops.slice(0, (ring.length - 1) * stride);
        for (let i = 0; i < ring.length - 1; i++) {
          if (originalEdge(i)) {
            const start = vertices[i] * stride;
            const edge = reference.slice(start, start + stride);
            if (edge.length === stride) {
              ops.splice(i * stride, stride, ...edge.map(translate));
            }
          }
        }
        return { ...set, ops };
      }),
    };
  });
};
