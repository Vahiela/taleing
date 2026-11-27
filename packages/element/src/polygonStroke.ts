import { curveCatmullRomCubicApproxPoints, pointFrom } from "@excalidraw/math";

import { seededRandom } from "@excalidraw/common";

import type { LocalPoint } from "@excalidraw/math";

import { getPolygonContours } from "./polygonContours";

import type { Op, Options, Drawable } from "roughjs/bin/core";
import type { RoughGenerator } from "roughjs/bin/generator";
import type { Point as RoughPoint } from "roughjs/bin/geometry";

import type { PolygonStrokeSource } from "./polygonContours";

const vertexKey = (x: number, y: number) =>
  `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;

const seedForGeometry = (seed: number, key: string) => {
  let hash = seed;
  for (let i = 0; i < key.length; i++) {
    hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  }
  return hash || 1;
};

const endpoint = (op: Op) =>
  pointFrom<LocalPoint>(
    op.data[op.data.length - 2],
    op.data[op.data.length - 1],
  );

// The native renderer advances its random stream in path order. Keep the
// reference operations for unchanged edges and give new vertices a seed
// based on their position, so closing a second slit leaves the first join alone.
export const restorePolygonStroke = (
  generator: RoughGenerator,
  source: PolygonStrokeSource,
  rings: readonly (readonly LocalPoint[])[],
  drawings: Drawable[],
  rounded: boolean,
  options: Options,
) => {
  const [dx, dy] = source.offset;
  const referenceContours = getPolygonContours(source.points);
  const referenceRings = referenceContours?.map(({ points }) => points) ?? [
    source.points,
  ];
  const referenceMethod = rounded
    ? "curve"
    : options.fill || referenceContours
    ? "polygon"
    : "linearPath";
  const references = referenceRings.map((ring) => ({
    keys: ring.map(([x, y]) => vertexKey(x + dx, y + dy)),
    drawing: generator[referenceMethod](
      ring as unknown as RoughPoint[],
      options,
    ),
  }));
  type ReferenceVertex = { ring: number; index: number };
  const indices = new Map<string, ReferenceVertex[]>();
  references.forEach(({ keys }, ring) =>
    keys.forEach((key, index) => {
      const existing = indices.get(key) ?? [];
      existing.push({ ring, index });
      indices.set(key, existing);
    }),
  );
  const translate = (op: Op): Op => ({
    op: op.op,
    data: op.data.map((value, index) => value + (index % 2 ? dy : dx)),
  });
  const stableKey = ([x, y]: LocalPoint) => vertexKey(x - dx, y - dy);

  return drawings.map((drawing, ringIndex) => {
    const ring = rings[ringIndex];
    const keys = ring.map(([x, y]) => vertexKey(x, y));
    const vertices = keys.map((key, i) => {
      const candidates = indices.get(key);
      if (!candidates?.length || candidates.length === 1) {
        return candidates?.[0];
      }

      const score = ({ ring, index }: ReferenceVertex) => {
        const sourceKeys = references[ring].keys;
        return (
          Number(keys[i - 1] === sourceKeys[index - 1]) +
          Number(keys[i + 1] === sourceKeys[index + 1])
        );
      };
      return candidates.reduce((best, candidate) =>
        score(candidate) > score(best) ? candidate : best,
      );
    });
    const originalEdge = (i: number) => {
      const start = vertices[i];
      const end = vertices[i + 1];
      return start && end?.ring === start.ring && end.index === start.index + 1
        ? start
        : undefined;
    };

    return {
      ...drawing,
      sets: drawing.sets.map((set) => {
        if (set.type === "fillSketch") {
          return set;
        }
        const originalOps = references.map(
          ({ drawing }) =>
            drawing.sets.find((candidate) => candidate.type === set.type)?.ops,
        );
        const roughness = drawing.options.roughness;
        const seed = drawing.options.seed;
        const vertexAt = (
          point: LocalPoint,
          amplitude: number,
          pass: number,
        ) => {
          const next = seededRandom(
            seedForGeometry(seed, `${set.type}:${pass}:${stableKey(point)}`),
          );
          return pointFrom<LocalPoint>(
            point[0] + amplitude * (2 * next() - 1),
            point[1] + amplitude * (2 * next() - 1),
          );
        };

        if (rounded) {
          const passes = set.ops.length / ring.length;
          if (!Number.isInteger(passes)) {
            return set;
          }

          const fillRoughness =
            set.type === "fillPath" && roughness
              ? roughness + drawing.options.fillShapeRoughnessGain
              : roughness;
          const ops = Array.from({ length: passes }, (_, pass) => {
            const referenceOp = ({ ring, index }: ReferenceVertex) =>
              originalOps[ring]?.[pass * references[ring].keys.length + index];

            const amplitude =
              pass === 0
                ? fillRoughness * (1 + fillRoughness * 0.2)
                : fillRoughness * 1.5 * (1 + fillRoughness * 0.22);
            const points = ring.map((point, i) => {
              const vertex = vertices[i];
              const op = vertex && referenceOp(vertex);
              return op
                ? endpoint(translate(op))
                : vertexAt(point, amplitude, pass);
            });
            const cubics = curveCatmullRomCubicApproxPoints(points);
            if (!cubics) {
              return set.ops.slice(
                pass * ring.length,
                (pass + 1) * ring.length,
              );
            }

            return [
              { op: "move" as const, data: [...points[0]] },
              ...cubics.map((cubic, i) => {
                const old = originalEdge(i);
                if (old) {
                  const last = references[old.ring].keys.length - 1;
                  const previous = vertices[Math.max(0, i - 1)];
                  const next = vertices[Math.min(ring.length - 1, i + 2)];
                  if (
                    previous?.ring === old.ring &&
                    previous.index === Math.max(0, old.index - 1) &&
                    next?.ring === old.ring &&
                    next.index === Math.min(last, old.index + 2)
                  ) {
                    const op = referenceOp({
                      ring: old.ring,
                      index: old.index + 1,
                    });
                    if (op) {
                      return translate(op);
                    }
                  }
                }
                return { op: "bcurveTo" as const, data: cubic.slice(1).flat() };
              }),
            ];
          }).flat();
          return { ...set, ops };
        }

        if (set.type === "fillPath") {
          return {
            ...set,
            ops: set.ops.map((op, i) => {
              const vertex = vertices[i];
              const old = vertex && originalOps[vertex.ring]?.[vertex.index];
              const amplitude = roughness * drawing.options.maxRandomnessOffset;
              return {
                op: op.op,
                data: old
                  ? translate(old).data
                  : [...vertexAt(ring[i], amplitude, 0)],
              };
            }),
          };
        }

        const stride = drawing.options.disableMultiStroke ? 2 : 4;
        const ops = ring.slice(1).flatMap((point, i) => {
          const old = originalEdge(i);
          const edge =
            old &&
            originalOps[old.ring]?.slice(
              old.index * stride,
              (old.index + 1) * stride,
            );
          if (edge?.length === stride) {
            return edge.map(translate);
          }
          const a = ring[i];
          return (
            generator.line(a[0], a[1], point[0], point[1], {
              ...options,
              seed: seedForGeometry(
                seed,
                `${stableKey(a)}:${stableKey(point)}`,
              ),
            }).sets[0]?.ops ?? []
          );
        });
        return { ...set, ops };
      }),
    };
  });
};
