import { describe, expect, it } from 'vitest';
import { ResourceSettings } from './resource-settings.js';
import { ParsedResourceSettings } from './parsed-resource-settings.js';
import { TestConfig } from '../utils/test-utils.test.js';
import { z } from 'zod';
import { OS } from '@codifycli/schemas';

describe('Resource options parser tests', () => {
  it('Parses default values from options', () => {
    const option: ResourceSettings<TestConfig> = {
      id: 'typeId',
      parameterSettings: {
        propA: { default: 'propA' },
        propB: { default: 'propB' },
        propC: { isEqual: () => true },
        propD: {},
      }
    }

    const result = new ParsedResourceSettings(option);
    expect(result.defaultValues).to.deep.eq({
      propA: 'propA',
      propB: 'propB'
    })
  })

  it('Throws an error when an import.requiredParameters is not declared', () => {
    const schema = {
      '$schema': 'http://json-schema.org/draft-07/schema',
      '$id': 'https://www.codifycli.com/git-clone.json',
      'title': 'Git-clone resource',
      'type': 'object',
      'properties': {
        'remote': {
          'type': 'string',
          'description': 'Remote tracking url to clone repo from. Equivalent to repository and only one should be specified'
        },
        'repository': {
          'type': 'string',
          'description': 'Remote repository to clone repo from. Equivalent to remote and only one should be specified'
        },
        'parentDirectory': {
          'type': 'string',
          'description': 'Parent directory to clone into. The folder name will use default git semantics which extracts the last part of the clone url. Only one of parentDirectory or directory can be specified'
        },
        'directory': {
          'type': 'string',
          'description': 'Directory to clone contents into. This value is directly passed into git clone. This differs from parent directory in that the last part of the path will be the folder name of the repo'
        },
        'autoVerifySSH': {
          'type': 'boolean',
          'description': 'Automatically verifies the ssh connection for ssh git clones. Defaults to true.'
        }
      },
      'additionalProperties': false,
      'oneOf': [
        { 'required': ['repository', 'directory'] },
        { 'required': ['repository', 'parentDirectory'] },
        { 'required': ['remote', 'directory'] }
      ]
    }

    const option: ResourceSettings<TestConfig> = {
      id: 'typeId',
      schema,
    }

    expect(() => new ParsedResourceSettings(option)).toThrowError();
  })

  it('Throws an error when refreshInput.requiredParameters is declared improperly', () => {
    const schema = {
      '$schema': 'http://json-schema.org/draft-07/schema',
      'type': 'object',
      'properties': {
        'remote': {
          'type': 'string',
        },
      },
      'additionalProperties': false,
    }

    const option: ResourceSettings<TestConfig> = {
      id: 'typeId',
      schema,
      refreshInput: {
        requiredParameters: ['import-error']
      }
    }

    expect(() => new ParsedResourceSettings(option)).toThrowError();
  })

  it('Throws an error when refreshInput.keys is declared improperly', () => {
    const schema = {
      '$schema': 'http://json-schema.org/draft-07/schema',
      'type': 'object',
      'properties': {
        'remote': {
          'type': 'string',
        },
      },
      'additionalProperties': false,
    }

    const option: ResourceSettings<TestConfig> = {
      id: 'typeId',
      schema,
      refreshInput: {
        keys: ['import-error']
      }
    }

    expect(() => new ParsedResourceSettings(option)).toThrowError();
  })

  it('Doesn\'t throw an error when an import.refreshValues is declared properly', () => {
    const schema = {
      '$schema': 'http://json-schema.org/draft-07/schema',
      'type': 'object',
      'properties': {
        'remote': {
          'type': 'string',
        },
      },
      'additionalProperties': false,
    }

    const option: ResourceSettings<TestConfig> = {
      id: 'typeId',
      schema,
      refreshInput: {
        keys: ['remote'],
      }
    }

    expect(() => new ParsedResourceSettings(option)).not.toThrowError()
  })

  it('Throws an error if a refreshInput.defaultValues key is not in the schema', () => {
    const schema = {
      '$schema': 'http://json-schema.org/draft-07/schema',
      'type': 'object',
      'properties': {
        'remote': {
          'type': 'string',
        },
      },
      'additionalProperties': false,
    }

    const option: ResourceSettings<TestConfig> = {
      id: 'typeId',
      schema,
      refreshInput: {
        defaultValues: {
          repository: 'abc'
        }
      }
    }

    expect(() => new ParsedResourceSettings(option)).toThrowError()
  })

  it('Keeps the root meta of a zod schema (oneOf, $comment)', () => {
    const schema = z.object({
      repository: z.string().optional().describe('Repository'),
      directory: z.string().optional().describe('Directory'),
      parentDirectory: z.string().optional().describe('Parent directory'),
    })
      .meta({ $comment: 'https://example.com', oneOf: [{ required: ['directory'] }, { required: ['parentDirectory'] }] })
      .describe('A repository');

    const result = new ParsedResourceSettings<any>({
      id: 'type',
      operatingSystems: [OS.Darwin],
      schema,
      refreshInput: { requiredParameters: ['repository'] },
    });

    expect(result.schema).toMatchObject({
      $comment: 'https://example.com',
      description: 'A repository',
      oneOf: [{ required: ['directory'] }, { required: ['parentDirectory'] }],
      title: 'type',
    });
  });

  it('Can handle a zod schema', () => {

    const schema = z.object({
      plugins: z
        .array(z.string())
        .describe(
          'Asdf plugins to install. See: https://github.com/asdf-community for a full list'
        )
        .optional(),
      repository: z
        .string()
        .describe('Remote repository to clone repo from. Equivalent to remote and only one should be specified')
        .optional(),
    }).meta({ $comment: 'https://codifycli.com/docs/resources/asdf/asdf' })
      .describe('This is my test resource');

    const option: ResourceSettings<z.infer<typeof schema>> = {
      id: 'typeId',
      operatingSystems: [OS.Darwin],
      schema,
      refreshInput: {
        defaultValues: {
          repository: 'abc'
        }
      }
    }

    expect((new ParsedResourceSettings(option)).schema).toMatchObject({
      '$schema': 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        plugins: {
          description: 'Asdf plugins to install. See: https://github.com/asdf-community for a full list',
          type: 'array',
          items: {
            "type": "string",
          },
        },
        repository: {
          description: 'Remote repository to clone repo from. Equivalent to remote and only one should be specified',
          type: 'string'
        }
      },
      additionalProperties: false,
      title: 'typeId',
      description: 'This is my test resource',
      '$comment': 'https://codifycli.com/docs/resources/asdf/asdf'
    })

    console.log((new ParsedResourceSettings(option)).schema)

  })
})
