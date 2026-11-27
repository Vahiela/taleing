import { pointsOnBezierCurves } from "points-on-curve";

import {
  curveCatmullRomCubicApproxPoints,
  lineSegment,
  lineSegmentIntersectionPoints,
  pointCenter,
  polygonArea,
  polygonFromPoints,
  polygonIncludesPoint,
  polygonSignedArea,
} from "@excalidraw/math";

import type { GlobalPoint, LocalPoint } from "@excalidraw/math";

import type { ExcalidrawLinearElement } from "./types";

export type PolygonStrokeSource = {
  points: readonly LocalPoint[];
  offset: LocalPoint;
};

export const getPolygonStrokeSource = (
  element: ExcalidrawLinearElement,
): PolygonStrokeSource | undefined => {
  const source = element.customData?.taleingSlitStroke;
  if (!Array.isArray(source?.points) || source.points.length < 4) {
    return undefined;
  }
  const isPoint = (point: unknown): point is LocalPoint =>
    Array.isArray(point) &&
    point.length === 2 &&
    point.every((coordinate) => Number.isFinite(coordinate));
  return isPoint(source.offset) && source.points.every(isPoint)
    ? source
    : undefined;
};

const samePoint = (a: LocalPoint | GlobalPoint, b: LocalPoint | GlobalPoint) =>
  a[0] === b[0] && a[1] === b[1];

export const encodePolygonWithHole = <Point extends GlobalPoint | LocalPoint>(
  outer: readonly Point[],
  hole: readonly Point[],
) => [...outer, outer[0], ...hole, hole[0], outer[0]];

// Store two closed contours in the existing points format. The doubled
// bridge cancels under even-odd fill for readers of the original format.
export const getPolygonWithHole = <Point extends GlobalPoint | LocalPoint>(
  points: readonly Point[],
) => {
  if (points.length < 9 || !samePoint(points[0], points[points.length - 1])) {
    return null;
  }

  const holeEnd = points.length - 2;
  for (let outerEnd = 3; outerEnd <= holeEnd - 4; outerEnd++) {
    const holeStart = outerEnd + 1;
    if (
      samePoint(points[0], points[outerEnd]) &&
      samePoint(points[holeStart], points[holeEnd])
    ) {
      return {
        outer: points.slice(0, holeStart),
        hole: points.slice(holeStart, holeEnd + 1),
        outerEnd,
        holeStart,
        holeEnd,
      };
    }
  }

  return null;
};

export const samplePolygonContour = (ring: LocalPoint[], rounded: boolean) => {
  if (!rounded) {
    return ring;
  }
  const curves = curveCatmullRomCubicApproxPoints(ring)!;
  return pointsOnBezierCurves(
    [ring[0], ...curves.flatMap((segment) => segment.slice(1))],
    0.5,
  ) as LocalPoint[];
};

export const closePolygonSlit = (
  vertices: readonly LocalPoint[],
  selected: ReadonlySet<number>,
) => {
  const length = vertices.length;
  const runs: { start: number; end: number }[] = [];
  for (const start of selected) {
    if (selected.has((start + length - 1) % length)) {
      continue;
    }
    let end = start;
    while (selected.has((end + 1) % length)) {
      end = (end + 1) % length;
    }
    runs.push({ start, end });
  }

  if (runs.length !== 2) {
    return null;
  }

  const walkBetweenRuns = (
    first: typeof runs[number],
    next: typeof runs[number],
  ) => {
    const points: LocalPoint[] = [];
    for (
      let i = (first.end + 1) % length;
      i !== next.start;
      i = (i + 1) % length
    ) {
      points.push(vertices[i]);
    }
    return {
      points,
      cap: pointCenter(vertices[first.end], vertices[next.start]),
    };
  };

  const first = walkBetweenRuns(runs[0], runs[1]);
  const second = walkBetweenRuns(runs[1], runs[0]);
  if (first.points.length < 3 || second.points.length < 3) {
    return null;
  }

  const [exterior, interior] =
    polygonArea(first.points) > polygonArea(second.points)
      ? [first, second]
      : [second, first];

  // Keep the outside cap near the original tip. Close the inner contour
  // across the mouth of the slit instead of pulling it towards that tip.
  const outer = polygonFromPoints([exterior.cap, ...exterior.points]);
  const hole = polygonFromPoints(interior.points);
  const outerArea = polygonSignedArea(outer);
  const holeArea = polygonSignedArea(hole);
  if (
    outerArea * holeArea >= 0 ||
    !hole.every((point) => polygonIncludesPoint(point, outer))
  ) {
    return null;
  }

  const edges = (points: readonly LocalPoint[]) =>
    points.slice(1).map((point, i) => lineSegment(points[i], point));
  const outerEdges = edges(outer);
  const holeEdges = edges(hole);
  const crosses = (
    edge: typeof outerEdges[number],
    boundaries: typeof outerEdges,
  ) =>
    boundaries.some((boundary) =>
      lineSegmentIntersectionPoints(edge, boundary),
    );
  if (
    holeEdges.some((edge) => crosses(edge, outerEdges)) ||
    crosses(holeEdges[holeEdges.length - 1], holeEdges.slice(1, -2)) ||
    crosses(outerEdges[0], outerEdges.slice(2, -1)) ||
    crosses(outerEdges[outerEdges.length - 1], outerEdges.slice(1, -2))
  ) {
    return null;
  }

  // Retain the original starting vertex when it survives. Making a new
  // corner the origin would also move the native curve's endpoint tangents.
  const keepStart = (ring: LocalPoint[]) => {
    const start = ring.findIndex((point) => samePoint(point, vertices[0]));
    return start > 0 ? [...ring.slice(start), ...ring.slice(0, start)] : ring;
  };
  const outerVertices = keepStart(outer.slice(0, -1));

  return {
    points: encodePolygonWithHole(outerVertices, keepStart(hole.slice(0, -1))),
    capIndex: outerVertices.indexOf(exterior.cap),
  };
};
