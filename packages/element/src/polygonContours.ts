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
  if (!Array.isArray(source?.points) || source.points.length < 3) {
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

type Point = GlobalPoint | LocalPoint;

export type PolygonContour<P extends Point> = {
  /** Inclusive offsets into the stored path, including the closing vertex. */
  start: number;
  end: number;
  points: P[];
};

export const encodePolygonContours = <P extends Point>(
  contours: readonly (readonly P[])[],
) => {
  const [outer, ...inner] = contours;
  const points = [...outer, outer[0]];
  for (const ring of inner) {
    points.push(...ring, ring[0], outer[0]);
  }
  return points;
};

// Closed contours share the original points format. Each subsidiary contour
// is reached from the first vertex and returns along that same invisible
// bridge. The single-hole encoding in older Taleing drawings is a special
// case of this layout.
export const getPolygonContours = <P extends Point>(
  points: readonly P[],
): PolygonContour<P>[] | null => {
  if (points.length < 9 || !samePoint(points[0], points[points.length - 1])) {
    return null;
  }

  const contours: PolygonContour<P>[] = [];
  const anchor = points[0];
  let bridgeEnd = points.length - 1;
  while (bridgeEnd >= 8) {
    const end = bridgeEnd - 1;
    let start = end - 3;
    while (
      start >= 4 &&
      (!samePoint(points[start - 1], anchor) ||
        !samePoint(points[start], points[end]))
    ) {
      start--;
    }
    if (start < 4) {
      break;
    }

    contours.push({ start, end, points: points.slice(start, end + 1) });
    bridgeEnd = start - 1;
  }

  if (!contours.length) {
    return null;
  }

  contours.push({
    start: 0,
    end: bridgeEnd,
    points: points.slice(0, bridgeEnd + 1),
  });
  return contours.reverse();
};

export const getPolygonVertexIndex = (
  contours: readonly PolygonContour<Point>[],
  index: number,
) => {
  const contour = contours.find(
    ({ start, end }) => index >= start && index <= end,
  );
  return contour ? (index === contour.end ? contour.start : index) : 0;
};

export const getPolygonSegmentIndex = (
  contours: readonly PolygonContour<Point>[],
  index: number,
) => {
  let offset = 0;
  for (const { start, end } of contours) {
    if (index >= start && index < end) {
      return offset + index - start;
    }
    offset += end - start;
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
    outer: outerVertices,
    inner: keepStart(hole.slice(0, -1)),
    capIndex: outerVertices.indexOf(exterior.cap),
  };
};
